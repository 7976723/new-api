package controller

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestFetchChannelAccountUsage_GroupsByProviderAndSortsByCalls(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/magpie/usage" {
			http.NotFound(w, r)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"period": "last:168h",
			"accounts": [
				{"provider": "codex", "account": "a@example.com", "calls": 1, "errors": 0, "input": 10, "output": 5, "cost": 1.5},
				{"provider": "codex", "account": "b@example.com", "calls": 2, "errors": 0, "input": 20, "output": 10, "cost": 3.0},
				{"provider": "claude", "account": "c@example.com", "calls": 3, "errors": 1, "input": 30, "output": 15, "cost": 0.5}
			]
		}`))
	}))
	defer srv.Close()

	instance := setting.MagpieChannelInstance{Name: "mini-test", BaseURL: srv.URL}
	client := &http.Client{}
	result := fetchChannelAccountUsage(context.Background(), client, instance, "last:168h")

	require.Empty(t, result.Error)
	require.Len(t, result.Providers, 2)

	assert.Equal(t, "claude", result.Providers[0].Provider)
	assert.Equal(t, "codex", result.Providers[1].Provider)

	require.Len(t, result.Providers[1].Accounts, 2)
	assert.Equal(t, "b***@example.com", result.Providers[1].Accounts[0].Account)
	assert.Equal(t, int64(2), result.Providers[1].Accounts[0].Calls)
	assert.Equal(t, "a***@example.com", result.Providers[1].Accounts[1].Account)
}

func TestFetchChannelAccountUsage_SendsReadKeyWhenConfigured(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"period": "last:168h", "accounts": []}`))
	}))
	defer srv.Close()

	instance := setting.MagpieChannelInstance{Name: "mini-test", BaseURL: srv.URL, ReadKey: "secret-key"}
	client := &http.Client{}
	result := fetchChannelAccountUsage(context.Background(), client, instance, "last:168h")

	require.Empty(t, result.Error)
	assert.Equal(t, "Bearer secret-key", gotAuth)
}

func TestFetchChannelAccountUsage_ReportsNon200AsError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()

	instance := setting.MagpieChannelInstance{Name: "mini-test", BaseURL: srv.URL}
	client := &http.Client{}
	result := fetchChannelAccountUsage(context.Background(), client, instance, "last:168h")

	assert.NotEmpty(t, result.Error)
	assert.Empty(t, result.Providers)
}

func TestFetchChannelAccountUsage_EmptyAccountsYieldsNoProviders(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"period": "last:168h", "accounts": []}`))
	}))
	defer srv.Close()

	instance := setting.MagpieChannelInstance{Name: "mini-test", BaseURL: srv.URL}
	client := &http.Client{}
	result := fetchChannelAccountUsage(context.Background(), client, instance, "last:168h")

	require.Empty(t, result.Error)
	assert.Empty(t, result.Providers)
}

func TestFetchChannelAccountUsage_MergesQuotaWindows(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/magpie/usage":
			_, _ = w.Write([]byte(`{"period": "last:168h", "accounts": [{"provider": "codex", "account": "a@example.com · Team", "calls": 4, "cost": 2.0}]}`))
		case "/v1/magpie/quotas":
			_, _ = w.Write([]byte(`{"data": [
				{"provider": "codex", "kind": "subscription", "plan": "team", "user": "a@example.com · Team",
				 "readAt": "2026-12-09T01:00:00+08:00",
				 "windows": [{"name": "5 hours", "used": 30, "remaining": 70, "resetsAt": "2026-12-09T02:00:00+08:00"},
				             {"name": "7 days", "used": 10, "remaining": 90, "resetsAt": "2026-12-11T08:00:00+08:00"}]},
				{"provider": "claude", "kind": "subscription", "plan": "max", "user": "idle@example.com",
				 "windows": [{"name": "5 hours", "used": 0, "remaining": 100}]},
				{"provider": "aigw", "kind": "balance", "user": "", "windows": []}
			]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	instance := setting.MagpieChannelInstance{Name: "m", BaseURL: srv.URL, AccountCaps: map[string]int{"a": 60}}
	result := fetchChannelAccountUsage(context.Background(), &http.Client{}, instance, "last:168h")

	require.Empty(t, result.Error)
	require.Len(t, result.Providers, 2)
	assert.Equal(t, "claude", result.Providers[0].Provider)
	idle := result.Providers[0].Accounts[0]
	assert.Equal(t, int64(0), idle.Calls)
	require.Len(t, idle.Windows, 1)
	assert.Zero(t, idle.CapPercent)
	assert.Empty(t, idle.ReadAt)

	codex := result.Providers[1].Accounts[0]
	assert.Equal(t, int64(4), codex.Calls)
	assert.Equal(t, "team", codex.Plan)
	require.Len(t, codex.Windows, 2)
	assert.Equal(t, "5 hours", codex.Windows[0].Name)
	assert.Equal(t, float64(70), codex.Windows[0].Remaining)
	assert.Equal(t, "2026-12-11T08:00:00+08:00", codex.Windows[1].ResetsAt)
	assert.Equal(t, 60, codex.CapPercent)
	assert.Equal(t, "2026-12-09T01:00:00+08:00", codex.ReadAt)
}

func TestFetchChannelAccountUsage_ResponseCarriesNoAccountEmail(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"period": "last:168h", "accounts": [{"provider": "claude", "account": "secret@example.com", "calls": 1}]}`))
	}))
	defer srv.Close()

	result := fetchChannelAccountUsage(context.Background(), &http.Client{}, setting.MagpieChannelInstance{Name: "m", BaseURL: srv.URL}, "last:168h")
	body, err := common.Marshal(result)
	require.NoError(t, err)
	assert.NotContains(t, string(body), "secret@example.com")
	for _, field := range []string{"cost", "input", "output"} {
		assert.NotContains(t, string(body), `"`+field+`"`)
	}
	assert.Equal(t, "se***et@example.com", result.Providers[0].Accounts[0].Account)
}

func TestFetchChannelAccountUsage_ReportsSubstitutedPeriodAsError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"period": "30d", "accounts": [{"provider": "claude", "account": "a@example.com", "calls": 1}]}`))
	}))
	defer srv.Close()

	result := fetchChannelAccountUsage(context.Background(), &http.Client{}, setting.MagpieChannelInstance{Name: "m", BaseURL: srv.URL}, "last:24h")

	assert.Contains(t, result.Error, "30d")
	assert.Empty(t, result.Providers)
}

func TestFetchChannelAccountUsage_AddsWeeklyResetsFromHistory(t *testing.T) {
	var historyDays string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/magpie/usage":
			_, _ = w.Write([]byte(`{"period": "last:168h", "accounts": [{"provider": "claude", "account": "a@example.com", "calls": 1}]}`))
		case "/v1/magpie/quotas":
			_, _ = w.Write([]byte(`{"data": [{"provider": "claude", "kind": "subscription", "plan": "max", "user": "a@example.com",
				"windows": [{"name": "7 days", "used": 15, "remaining": 85, "resetsAt": "2026-12-22T16:00:00Z"}]}]}`))
		case "/v1/magpie/quotas/history":
			historyDays = r.URL.Query().Get("days")
			_, _ = w.Write([]byte(`{"object": "list", "data": [{"provider": "claude", "user": "a@example.com", "lines": [
				{"name": "7 days", "points": [
					{"at": "2026-12-15T15:58:41Z", "left": 15, "start": "2026-12-08T16:00:00Z", "resetsAt": "2026-12-15T16:00:00Z"},
					{"at": "2026-12-15T16:19:43Z", "left": 100, "start": "2026-12-15T16:00:00Z", "resetsAt": "2026-12-22T16:00:00Z"},
					{"at": "2026-12-15T16:24:44Z", "left": 100, "start": "2026-12-15T16:00:00Z", "resetsAt": "2026-12-22T16:00:00Z"}
				]},
				{"name": "7 days · Fable", "points": [
					{"at": "2026-12-15T15:58:41Z", "left": 20, "resetsAt": "2026-12-15T16:00:00Z"},
					{"at": "2026-12-15T16:19:43Z", "left": 100, "resetsAt": "2026-12-22T16:00:00Z"}
				]}
			]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	result := fetchChannelAccountUsage(context.Background(), &http.Client{}, setting.MagpieChannelInstance{Name: "m", BaseURL: srv.URL}, "last:168h")

	require.Empty(t, result.Error)
	assert.Equal(t, "8", historyDays)
	require.Len(t, result.Providers, 1)
	require.Len(t, result.Providers[0].Accounts, 1)
	account := result.Providers[0].Accounts[0]
	require.Len(t, account.WeeklyResets, 1)
	assert.Equal(t, "2026-12-15T16:00:00Z", account.WeeklyResets[0].At)
	assert.Equal(t, "2026-12-15T16:19:43Z", account.WeeklyResets[0].ReadAt)
}

func TestWeeklyResetEvents_IgnoresARollingDeadline(t *testing.T) {
	points := []magpieQuotaHistPoint{
		{At: "2026-12-15T10:00:00Z", Left: 40, ResetsAt: "2026-12-15T17:00:00Z"},
		{At: "2026-12-15T10:05:00Z", Left: 40, ResetsAt: "2026-12-15T17:05:00Z"},
	}
	assert.Empty(t, weeklyResetEvents(points))
}

func TestWeeklyResetEvents_DatesARefillBeforeItsDeadlineByItsReading(t *testing.T) {
	points := []magpieQuotaHistPoint{
		{At: "2026-12-13T12:15:00Z", Left: 5, Start: "2026-12-08T16:00:00Z", ResetsAt: "2026-12-15T16:00:00Z"},
		{At: "2026-12-13T12:21:00Z", Left: 100, Start: "2026-12-13T12:15:00Z", ResetsAt: "2026-12-15T16:00:00Z"},
	}
	events := weeklyResetEvents(points)
	require.Len(t, events, 1)
	assert.Equal(t, "2026-12-13T12:21:00Z", events[0].At)
	assert.Equal(t, "2026-12-13T12:21:00Z", events[0].ReadAt)
}

func TestMaskAccount(t *testing.T) {
	cases := []struct{ account, plan, want string }{
		{"MY1234511@example.org", "", "MY***11@example.org"},
		{"abcde@example.com", "", "ab***de@example.com"},
		{"abcde@example.com", "pro", "ab***de@example.com · Pro"},
		{"longname@example.com · Team", "team", "lo***me@example.com · Team"},
		{"longname@example.com · Team", "", "lo***me@example.com · Team"},
		{"not-an-email", "", "no***il"},
	}
	for _, c := range cases {
		assert.Equal(t, c.want, maskAccount(c.account, c.plan), c.account)
	}
}
