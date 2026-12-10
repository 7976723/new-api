/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  ChannelAccountUsageAccount,
  ChannelAccountUsageChannel,
} from '@/features/dashboard/types'
import { api } from '@/lib/api'

import { ChannelAccountsCharts } from '../channel-accounts-charts'

const HOUR = 3_600_000

function account(
  name: string,
  five: number,
  weekly: number,
  extra: Partial<ChannelAccountUsageAccount> = {}
): ChannelAccountUsageAccount {
  const resets = new Date(Date.now() + 3 * HOUR).toISOString()
  return {
    provider: 'claude',
    account: name,
    calls: 10,
    errors: 0,
    windows: [
      { name: '5 hours', used: five, remaining: 100 - five, resets_at: resets },
      {
        name: '7 days',
        used: weekly,
        remaining: 100 - weekly,
        resets_at: resets,
      },
    ],
    ...extra,
  }
}

function serve(accounts: ChannelAccountUsageAccount[]) {
  const channels: ChannelAccountUsageChannel[] = [
    { name: 'mini-test', providers: [{ provider: 'claude', accounts }] },
  ]
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: channels },
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChannelAccountsCharts
        selectedRangeDays={7}
        onSelectedRangeDaysChange={() => undefined}
      />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.useRealTimers()
})

describe('ChannelAccountsCharts pool status', () => {
  it('says no account can take requests when every account is blocked, though the 5-hour average is high', async () => {
    serve([
      account('a***a@x.test', 0, 100),
      account('b***b@x.test', 100, 18),
      account('c***c@x.test', 56, 29, { cap_percent: 60 }),
    ])

    expect(
      await screen.findByText('No account can take requests now')
    ).toBeInTheDocument()
    expect(screen.getByText('0 / 3')).toBeInTheDocument()
    expect(screen.getAllByText('No usable account').length).toBeGreaterThan(0)
  })

  it('shows 0% on the 5-hour gauge but the 7-day remainder on the 7-day gauge when no account is usable', async () => {
    serve([
      account('a***a@x.test', 0, 100),
      account('b***b@x.test', 100, 18),
      account('c***c@x.test', 56, 29, { cap_percent: 60 }),
    ])

    const fiveHour = (await screen.findByText('Pool 5-hour quota remaining'))
      .parentElement as HTMLElement
    const sevenDay = screen.getByText('Pool 7-day quota remaining')
      .parentElement as HTMLElement

    expect(await within(fiveHour).findByText('0% left')).toBeInTheDocument()
    expect(
      within(fiveHour).getByText(
        '0 usable accounts hold 0% of the quota of all 3 accounts'
      )
    ).toBeInTheDocument()
    expect(within(sevenDay).getByText('51% left')).toBeInTheDocument()
    expect(
      within(sevenDay).getByText('Average 7-day remaining of all 3 accounts')
    ).toBeInTheDocument()
  })

  it('counts the unusable accounts by reason, one reason per account', async () => {
    serve([
      account('a***a@x.test', 0, 100),
      account('b***b@x.test', 100, 18),
      account('c***c@x.test', 56, 29, { cap_percent: 60 }),
    ])

    expect(
      await screen.findByText(
        'All 3 accounts are unusable: 1 with the 5-hour window used up · 1 with the 7-day window used up · 1 held by their own cap'
      )
    ).toBeInTheDocument()
  })

  it('says how many more are unusable while some account can still serve, and hides the line when none is blocked', async () => {
    serve([account('a***a@x.test', 100, 100), account('b***b@x.test', 30, 20)])

    expect(
      await screen.findByText(
        '1 more unusable: 1 with the 7-day window used up'
      )
    ).toBeInTheDocument()
  })

  it('shows no unusable line when every account can serve', async () => {
    serve([account('a***a@x.test', 30, 20)])

    expect(await screen.findByText('1 / 1')).toBeInTheDocument()
    expect(screen.queryByText(/unusable/)).not.toBeInTheDocument()
  })

  it("measures the 5-hour gauge as the usable accounts' remaining quota over all accounts", async () => {
    serve([
      account('u1***@x.test', 30, 20),
      account('u2***@x.test', 20, 20),
      account('u3***@x.test', 10, 20),
      ...Array.from({ length: 7 }, (_, i) =>
        account(`b${i}***@x.test`, 100, 10)
      ),
    ])

    const fiveHour = (await screen.findByText('Pool 5-hour quota remaining'))
      .parentElement as HTMLElement

    expect(await within(fiveHour).findByText('24% left')).toBeInTheDocument()
    expect(
      within(fiveHour).getByText(
        '3 usable accounts hold 24% of the quota of all 10 accounts'
      )
    ).toBeInTheDocument()
  })

  it('counts only usable accounts and raises no alert while one can still serve', async () => {
    serve([
      account('a***a@x.test', 0, 100),
      account('b***b@x.test', 30, 20),
      account('c***c@x.test', 54, 29, { cap_percent: 60 }),
    ])

    expect(await screen.findByText('2 / 3')).toBeInTheDocument()
    expect(
      screen.queryByText('No account can take requests now')
    ).not.toBeInTheDocument()
  })

  it('names the reason on a blocked account row and flags an old quota reading', async () => {
    serve([
      account('a***a@x.test', 61, 13, {
        cap_percent: 60,
        read_at: new Date(Date.now() - 2 * HOUR).toISOString(),
      }),
    ])

    const channelRow = await screen.findByText('mini-test')
    channelRow.click()

    expect(
      await screen.findByText('Blocked: at its 60% cap (61% used)')
    ).toBeInTheDocument()
    expect(screen.getByText(/Quota read 2h \d+m ago/)).toBeInTheDocument()
  })
})
