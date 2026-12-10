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
)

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

	byProvider := make(map[string][]ChannelAccountUsageAccount)
	var providerOrder []string
	for _, k := range order {
		if _, ok := byProvider[k.provider]; !ok {
			providerOrder = append(providerOrder, k.provider)
		}
		r := *rows[k]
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
