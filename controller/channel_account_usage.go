package controller

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting"

	"github.com/gin-gonic/gin"
	"golang.org/x/sync/errgroup"
)

const (
	channelAccountUsageRequestTimeout = 30 * time.Second
	channelAccountUsageHTTPTimeout    = 10 * time.Second
	// channelAccountHistoryDays covers the current 7-day window plus a day of
	// slack, so every account's latest weekly reset is in the history read.
	channelAccountHistoryDays = 8
	// channelAccountHistorySlack is magpie's tolerance for a deadline that
	// moves with the reading (quotaHistSlack in quota_history.go).
	channelAccountHistorySlack = 5 * time.Minute
)

// ChannelAccountWeeklyReset is one moment a 7-day window started again, as
// magpie's /v1/magpie/quotas/history tells it. At is the reset moment; ReadAt
// is when the reading that showed it was taken.
type ChannelAccountWeeklyReset struct {
	At     string `json:"at"`
	ReadAt string `json:"read_at"`
}

// ChannelAccountQuotaWindow is one allowance window of an account, as
// magpie's /v1/magpie/quotas tells it: used and remaining are percents.
type ChannelAccountQuotaWindow struct {
	Name      string  `json:"name"`
	Used      float64 `json:"used"`
	Remaining float64 `json:"remaining"`
	ResetsAt  string  `json:"resets_at,omitempty"`
	Unlimited bool    `json:"unlimited,omitempty"`
}

// ChannelAccountUsageAccount is one provider+account row inside a channel,
// shaped from magpie's /v1/magpie/usage accounts[] entries.
type ChannelAccountUsageAccount struct {
	Provider string `json:"provider"`
	Account  string `json:"account"`
	Plan     string `json:"plan,omitempty"`
	// CapPercent is the usage cap set on the account in magpie, as configured
	// in the instance's account_caps; 0 means none is known.
	CapPercent int `json:"cap_percent,omitempty"`
	// ReadAt is when magpie last read the account's quota from its vendor.
	ReadAt  string                      `json:"read_at,omitempty"`
	Calls   int64                       `json:"calls"`
	Errors  int64                       `json:"errors"`
	Windows []ChannelAccountQuotaWindow `json:"windows"`
	// WeeklyResets are the 7-day window's restarts seen in magpie's history,
	// oldest first. The next reset stays on the window's resets_at.
	WeeklyResets []ChannelAccountWeeklyReset `json:"weekly_resets,omitempty"`
}

// ChannelAccountUsageProviderGroup groups a channel's accounts by provider.
type ChannelAccountUsageProviderGroup struct {
	Provider string                       `json:"provider"`
	Accounts []ChannelAccountUsageAccount `json:"accounts"`
}

// ChannelAccountUsageChannel is one configured magpie instance's result.
type ChannelAccountUsageChannel struct {
	Name      string                             `json:"name"`
	Providers []ChannelAccountUsageProviderGroup `json:"providers"`
	Error     string                             `json:"error,omitempty"`
}

type magpieUsageResponse struct {
	Period   string `json:"period"`
	Accounts []struct {
		Provider string `json:"provider"`
		Account  string `json:"account"`
		Calls    int64  `json:"calls"`
		Errors   int64  `json:"errors"`
	} `json:"accounts"`
}

type magpieQuotasResponse struct {
	Data []struct {
		Provider string `json:"provider"`
		Kind     string `json:"kind"`
		Plan     string `json:"plan"`
		User     string `json:"user"`
		ReadAt   string `json:"readAt"`
		Windows  []struct {
			Name      string  `json:"name"`
			Used      float64 `json:"used"`
			Remaining float64 `json:"remaining"`
			ResetsAt  string  `json:"resetsAt"`
			Unlimited bool    `json:"unlimited"`
		} `json:"windows"`
	} `json:"data"`
}

type magpieQuotaHistoryResponse struct {
	Data []struct {
		Provider string `json:"provider"`
		User     string `json:"user"`
		Lines    []struct {
			Name   string                 `json:"name"`
			Points []magpieQuotaHistPoint `json:"points"`
		} `json:"lines"`
	} `json:"data"`
}

// magpieQuotaHistPoint is one reading of a window in magpie's history. Left is
// the remaining percent; Start and ResetsAt may be absent.
type magpieQuotaHistPoint struct {
	At       string  `json:"at"`
	Left     float64 `json:"left"`
	Start    string  `json:"start"`
	ResetsAt string  `json:"resetsAt"`
}

func parseHistTime(s string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, s)
	return t, err == nil
}

// histPointStartsNewCycle says whether b, read after a, belongs to a window
// that started again. It mirrors newCycle in magpie's quota_history.go.
func histPointStartsNewCycle(a, b magpieQuotaHistPoint) bool {
	aReset, aOK := parseHistTime(a.ResetsAt)
	bReset, bOK := parseHistTime(b.ResetsAt)
	bAt, bAtOK := parseHistTime(b.At)
	if !aOK && !bOK {
		return b.Left > a.Left+5
	}
	if !aOK || !bOK || !bAtOK {
		return true
	}
	if !aReset.After(bAt) {
		return true
	}
	moved := bReset.Sub(aReset)
	aAt, aAtOK := parseHistTime(a.At)
	if !aAtOK {
		return true
	}
	rolling := moved > 0 && (moved-bAt.Sub(aAt)).Abs() <= channelAccountHistorySlack
	if !rolling && moved.Abs() <= channelAccountHistorySlack && b.Left > a.Left+5 {
		return true
	}
	return moved > bAt.Sub(aAt)+channelAccountHistorySlack || moved < -channelAccountHistorySlack
}

// weeklyResetEvents lists the 7-day window's restarts in an account's points.
// The moment is the previous reading's deadline when that deadline had already
// passed, because that is when the reset happened. A refill that leaves the
// deadline ahead of the reading is dated by the reading that saw it.
func weeklyResetEvents(points []magpieQuotaHistPoint) []ChannelAccountWeeklyReset {
	var out []ChannelAccountWeeklyReset
	for i := 1; i < len(points); i++ {
		a, b := points[i-1], points[i]
		if !histPointStartsNewCycle(a, b) {
			continue
		}
		bAt, ok := parseHistTime(b.At)
		if !ok {
			continue
		}
		at := b.At
		if prevReset, ok := parseHistTime(a.ResetsAt); ok && !prevReset.After(bAt) {
			at = a.ResetsAt
		}
		if len(out) > 0 && out[len(out)-1].At == at {
			continue
		}
		out = append(out, ChannelAccountWeeklyReset{At: at, ReadAt: b.At})
	}
	return out
}

func getMagpieJSON(ctx context.Context, client *http.Client, instance setting.MagpieChannelInstance, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, instance.BaseURL+path, nil)
	if err != nil {
		return err
	}
	if instance.ReadKey != "" {
		req.Header.Set("Authorization", "Bearer "+instance.ReadKey)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("magpie returned non-200 status")
	}
	return common.DecodeJson(resp.Body, out)
}

func fetchChannelAccountUsage(ctx context.Context, client *http.Client, instance setting.MagpieChannelInstance, period string) ChannelAccountUsageChannel {
	result := ChannelAccountUsageChannel{Name: instance.Name, Providers: []ChannelAccountUsageProviderGroup{}}

	var usage magpieUsageResponse
	if err := getMagpieJSON(ctx, client, instance, "/v1/magpie/usage?period="+url.QueryEscape(period), &usage); err != nil {
		result.Error = err.Error()
		return result
	}
	// magpie answers an unknown period with another one; never show that as the asked range.
	if usage.Period != period {
		result.Error = fmt.Sprintf("magpie summarized period %q instead of %q", usage.Period, period)
		return result
	}

	// Quotas are optional: an older magpie or a failed read only loses the windows.
	var quotas magpieQuotasResponse
	_ = getMagpieJSON(ctx, client, instance, "/v1/magpie/quotas", &quotas)

	type accountKey struct{ provider, account string }
	rows := make(map[accountKey]*ChannelAccountUsageAccount)
	var order []accountKey
	row := func(k accountKey) *ChannelAccountUsageAccount {
		if r, ok := rows[k]; ok {
			return r
		}
		r := &ChannelAccountUsageAccount{Provider: k.provider, Account: k.account, Windows: []ChannelAccountQuotaWindow{}}
		rows[k] = r
		order = append(order, k)
		return r
	}

	for _, a := range usage.Accounts {
		r := row(accountKey{a.Provider, a.Account})
		r.Calls, r.Errors = a.Calls, a.Errors
	}
	for _, q := range quotas.Data {
		if q.Kind != "subscription" || q.User == "" || len(q.Windows) == 0 {
			continue
		}
		r := row(accountKey{q.Provider, q.User})
		r.Plan = q.Plan
		r.ReadAt = q.ReadAt
		for _, w := range q.Windows {
			r.Windows = append(r.Windows, ChannelAccountQuotaWindow{
				Name:      w.Name,
				Used:      w.Used,
				Remaining: w.Remaining,
				ResetsAt:  w.ResetsAt,
				Unlimited: w.Unlimited,
			})
		}
	}

	// History is optional too: without it the calendar loses past resets.
	var history magpieQuotaHistoryResponse
	_ = getMagpieJSON(ctx, client, instance, fmt.Sprintf("/v1/magpie/quotas/history?days=%d", channelAccountHistoryDays), &history)
	weeklyResets := make(map[accountKey][]ChannelAccountWeeklyReset)
	for _, h := range history.Data {
		k := accountKey{h.Provider, strings.ToLower(h.User)}
		for _, line := range h.Lines {
			if line.Name != "7 days" {
				continue
			}
			weeklyResets[k] = append(weeklyResets[k], weeklyResetEvents(line.Points)...)
		}
	}

	byProvider := make(map[string][]ChannelAccountUsageAccount)
	var providerOrder []string
	for _, k := range order {
		if _, ok := byProvider[k.provider]; !ok {
			providerOrder = append(providerOrder, k.provider)
		}
		r := *rows[k]
		r.WeeklyResets = weeklyResets[accountKey{k.provider, strings.ToLower(k.account)}]
		address, _, _ := strings.Cut(r.Account, " ")
		user, _, _ := strings.Cut(address, "@")
		r.CapPercent = instance.AccountCaps[user]
		r.Account = maskAccount(r.Account, r.Plan)
		byProvider[k.provider] = append(byProvider[k.provider], r)
	}

	sort.Strings(providerOrder)
	for _, provider := range providerOrder {
		accounts := byProvider[provider]
		sort.SliceStable(accounts, func(i, j int) bool { return accounts[i].Calls > accounts[j].Calls })
		result.Providers = append(result.Providers, ChannelAccountUsageProviderGroup{
			Provider: provider,
			Accounts: accounts,
		})
	}

	return result
}

// maskAccount hides the middle of an account's user name so the panel can be
// shown to any logged-in user: the first two and last two characters of the
// user name stay, the domain stays whole ("ab***yz@example.com"). The plan
// follows once (" · Team"): magpie's own suffix on the name is replaced by
// the plan when the quotas name one.
func maskAccount(account, plan string) string {
	address, suffix := account, ""
	if i := strings.Index(account, " "); i >= 0 {
		address, suffix = account[:i], account[i:]
	}
	if plan != "" {
		suffix = " · " + strings.ToUpper(plan[:1]) + plan[1:]
	}
	user, domain, isEmail := strings.Cut(address, "@")
	runes := []rune(user)
	masked := string(runes[:min(1, len(runes))]) + "***"
	if len(runes) > 4 {
		masked = string(runes[:2]) + "***" + string(runes[len(runes)-2:])
	}
	if isEmail {
		masked += "@" + domain
	}
	return masked + suffix
}

// GetChannelAccountUsage reports, per configured magpie instance (channel),
// each provider account's calls and quota windows, read directly from
// magpie's read-only usage and quotas APIs.
func GetChannelAccountUsage(c *gin.Context) {
	days, err := strconv.Atoi(strings.TrimSuffix(c.DefaultQuery("period", "7d"), "d"))
	if err != nil || days < 1 || days > 366 {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "invalid period"})
		return
	}
	// A rolling window of whole days: magpie's presets only cover 7d and 30d.
	period := fmt.Sprintf("last:%dh", days*24)
	instances := setting.ChannelAccountsMagpieInstances

	if len(instances) == 0 {
		c.JSON(http.StatusOK, gin.H{"success": true, "message": "", "data": []ChannelAccountUsageChannel{}})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), channelAccountUsageRequestTimeout)
	defer cancel()

	client := &http.Client{Timeout: channelAccountUsageHTTPTimeout}
	results := make([]ChannelAccountUsageChannel, len(instances))

	g, gCtx := errgroup.WithContext(ctx)
	for i, instance := range instances {
		g.Go(func() error {
			results[i] = fetchChannelAccountUsage(gCtx, client, instance, period)
			return nil
		})
	}
	g.Wait()

	c.JSON(http.StatusOK, gin.H{"success": true, "message": "", "data": results})
}
