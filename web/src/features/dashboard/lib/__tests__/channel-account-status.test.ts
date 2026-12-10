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
import { describe, expect, test } from 'vitest'

import type { ChannelAccountUsageAccount } from '@/features/dashboard/types'

import {
  formatDurationShort,
  getAccountStatus,
} from '../channel-account-status'

const NOW = Date.parse('2026-12-10T12:00:00+09:00')
const LATER = '2026-12-10T16:00:00+09:00'
const EARLIER = '2026-12-10T11:00:00+09:00'

function account(
  five: number | null,
  weekly: number | null,
  extra: Partial<ChannelAccountUsageAccount> = {}
): ChannelAccountUsageAccount {
  const windows = []
  if (five !== null) {
    windows.push({
      name: '5 hours',
      used: five,
      remaining: 100 - five,
      resets_at: LATER,
    })
  }
  if (weekly !== null) {
    windows.push({
      name: '7 days',
      used: weekly,
      remaining: 100 - weekly,
      resets_at: LATER,
    })
  }
  return {
    provider: 'claude',
    account: 'ab***yz@example.com',
    windows,
    calls: 0,
    errors: 0,
    ...extra,
  }
}

describe('getAccountStatus', () => {
  test('account without a 5-hour or 7-day window is unknown', () => {
    expect(getAccountStatus(account(null, null), NOW)).toEqual({
      state: 'unknown',
    })
  })

  test('account with room in both windows and no cap is usable', () => {
    expect(getAccountStatus(account(46, 41), NOW)).toEqual({ state: 'usable' })
  })

  test('full 7-day window blocks even when the 5-hour window is empty', () => {
    expect(getAccountStatus(account(0, 100), NOW)).toEqual({
      state: 'blocked',
      block: { kind: 'weekly_full', resetsAt: LATER },
    })
  })

  test('full 5-hour window blocks and reports its reset time', () => {
    expect(getAccountStatus(account(100, 18), NOW)).toEqual({
      state: 'blocked',
      block: { kind: 'five_hour_full', resetsAt: LATER },
    })
  })

  test('window whose reset has passed no longer blocks', () => {
    const a = account(100, 10)
    a.windows[0].resets_at = EARLIER
    expect(getAccountStatus(a, NOW)).toEqual({ state: 'usable' })
  })

  test('usage past the account cap is blocked as cap reached', () => {
    expect(getAccountStatus(account(61, 13, { cap_percent: 60 }), NOW)).toEqual(
      {
        state: 'blocked',
        block: { kind: 'cap_reached', cap: 60, used: 61, resetsAt: LATER },
      }
    )
  })

  test('usage within 5 points of the cap is blocked as cap near', () => {
    expect(getAccountStatus(account(56, 29, { cap_percent: 60 }), NOW)).toEqual(
      {
        state: 'blocked',
        block: { kind: 'cap_near', cap: 60, used: 56, resetsAt: LATER },
      }
    )
  })

  test('usage 6 points under the cap is usable', () => {
    expect(getAccountStatus(account(54, 13, { cap_percent: 60 }), NOW)).toEqual(
      { state: 'usable' }
    )
  })

  test('usage over a cap is ignored when no cap is configured', () => {
    expect(getAccountStatus(account(61, 13), NOW)).toEqual({ state: 'usable' })
  })
})

describe('formatDurationShort', () => {
  test.each([
    [0, '0m'],
    [59 * 60_000, '59m'],
    [3 * 3_600_000 + 31 * 60_000, '3h 31m'],
    [26 * 3_600_000, '1d 2h'],
  ])('formats %i ms as %s', (ms, expected) => {
    expect(formatDurationShort(ms)).toBe(expected)
  })
})
