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
import type {
  ChannelAccountQuotaWindow,
  ChannelAccountUsageAccount,
} from '@/features/dashboard/types'

export const FIVE_HOUR_WINDOW = '5 hours'
export const WEEKLY_WINDOW = '7 days'
// magpie holds an account this many points short of its cap, so a turn does
// not carry it past the cap (cap_near.go nearCapPoints).
export const NEAR_CAP_POINTS = 5
export const STALE_READ_MS = 30 * 60_000

export type AccountBlock =
  | { kind: 'five_hour_full' | 'weekly_full'; resetsAt?: string }
  | {
      kind: 'cap_reached' | 'cap_near'
      cap: number
      used: number
      resetsAt?: string
    }

export type AccountStatus =
  | { state: 'unknown' }
  | { state: 'usable' }
  | { state: 'blocked'; block: AccountBlock }

export function formatDurationShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m'
  const totalMinutes = Math.floor(ms / 60_000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

function windowUsedNow(
  w: ChannelAccountQuotaWindow | undefined,
  now: number
): number | null {
  if (!w || w.unlimited) return null
  // A window whose reset has passed is empty again, whatever the last reading says.
  if (w.resets_at && new Date(w.resets_at).getTime() <= now) return 0
  return w.used
}

export function getAccountStatus(
  account: ChannelAccountUsageAccount,
  now: number
): AccountStatus {
  const five = account.windows?.find((w) => w.name === FIVE_HOUR_WINDOW)
  const weekly = account.windows?.find((w) => w.name === WEEKLY_WINDOW)
  if (!five && !weekly) return { state: 'unknown' }

  const fiveUsed = windowUsedNow(five, now)
  const weeklyUsed = windowUsedNow(weekly, now)
  if (weeklyUsed !== null && weeklyUsed >= 100) {
    return {
      state: 'blocked',
      block: { kind: 'weekly_full', resetsAt: weekly?.resets_at },
    }
  }
  if (fiveUsed !== null && fiveUsed >= 100) {
    return {
      state: 'blocked',
      block: { kind: 'five_hour_full', resetsAt: five?.resets_at },
    }
  }

  const cap = account.cap_percent ?? 0
  if (cap <= 0) return { state: 'usable' }
  const candidates: Array<{ used: number; resetsAt?: string }> = []
  if (weeklyUsed !== null) {
    candidates.push({ used: weeklyUsed, resetsAt: weekly?.resets_at })
  }
  if (fiveUsed !== null) {
    candidates.push({ used: fiveUsed, resetsAt: five?.resets_at })
  }
  const capped = candidates.sort((a, b) => b.used - a.used)[0]
  if (!capped) return { state: 'usable' }
  if (capped.used >= cap) {
    return {
      state: 'blocked',
      block: {
        kind: 'cap_reached',
        cap,
        used: capped.used,
        resetsAt: capped.resetsAt,
      },
    }
  }
  if (capped.used >= cap - NEAR_CAP_POINTS) {
    return {
      state: 'blocked',
      block: {
        kind: 'cap_near',
        cap,
        used: capped.used,
        resetsAt: capped.resetsAt,
      },
    }
  }
  return { state: 'usable' }
}
