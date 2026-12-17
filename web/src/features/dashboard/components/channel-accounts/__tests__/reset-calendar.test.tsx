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
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ResetCalendarCard, type ResetCalendarAccount } from '../reset-calendar'

// A local-time instant in December 2026, so the calendar grid is fixed.
function dec(day: number, hour: number, minute = 0): string {
  return new Date(2026, 11, day, hour, minute).toISOString()
}

function cell(day: number): HTMLElement {
  const label = screen
    .getAllByText(String(day))
    .find((el) => el.closest('.rounded-md'))
  if (!label) throw new Error(`no calendar cell for day ${day}`)
  return label.closest('.rounded-md') as HTMLElement
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ResetCalendarCard', () => {
  it('draws past resets on their real day, the next reset on its own day, and marks a stale reading', () => {
    const accounts: ResetCalendarAccount[] = [
      {
        name: 'a***a@x.test',
        // Read more than an hour before the test time.
        history: [{ at: dec(9, 9), readAt: dec(9, 9, 5) }],
        resetsAt: dec(23, 10),
        readAt: dec(16, 11),
      },
    ]

    render(<ResetCalendarCard accounts={accounts} />)

    // The past reset shows on 9 December, flagged as a stale reading.
    expect(within(cell(9)).getByText('1⚠')).toBeInTheDocument()
    // The next reset shows on 23 December, not projected onto 16 December.
    expect(within(cell(23)).getByText('1')).toBeInTheDocument()
    expect(within(cell(16)).queryByText(/^1$/)).not.toBeInTheDocument()
  })

  it('splits today into occurred and upcoming counts', () => {
    const accounts: ResetCalendarAccount[] = [
      {
        name: 'a***a@x.test',
        history: [{ at: dec(16, 8), readAt: dec(16, 11, 50) }],
      },
      {
        name: 'b***b@x.test',
        resetsAt: dec(16, 20),
        readAt: dec(16, 11, 55),
      },
    ]

    render(<ResetCalendarCard accounts={accounts} />)

    const today = cell(16)
    expect(within(today).getByText('1✓')).toBeInTheDocument()
    expect(within(today).getByText('1◷')).toBeInTheDocument()
    expect(within(today).queryByText(/⚠/)).not.toBeInTheDocument()
  })

  it('leaves out an account without a next reset or history', () => {
    render(<ResetCalendarCard accounts={[{ name: 'a***a@x.test' }]} />)

    expect(within(cell(16)).queryByText(/^1$/)).not.toBeInTheDocument()
  })

  it('counts only this natural week in the By weekday view', () => {
    // Three resets last Sunday (12-13), one upcoming this Sunday (12-20),
    // and one upcoming next Monday (12-21). The test clock is Wed 12-16.
    const accounts: ResetCalendarAccount[] = [
      {
        name: 'a***a@x.test',
        history: [{ at: dec(13, 20, 21), readAt: dec(16, 11, 30) }],
      },
      {
        name: 'b***b@x.test',
        history: [{ at: dec(13, 22, 52), readAt: dec(16, 11, 31) }],
      },
      {
        name: 'c***c@x.test',
        history: [{ at: dec(13, 23), readAt: dec(16, 11, 32) }],
        resetsAt: dec(20, 23),
        readAt: dec(16, 11, 33),
      },
      {
        name: 'd***d@x.test',
        resetsAt: dec(21, 9),
        readAt: dec(16, 11, 34),
      },
    ]

    render(<ResetCalendarCard accounts={accounts} />)
    fireEvent.click(screen.getByRole('tab', { name: 'By weekday' }))

    // Sunday afternoon shows only the 12-20 reset; last Sunday's three and
    // next Monday's one fall outside Monday 12-14 through Sunday 12-20.
    expect(screen.queryByText('4')).not.toBeInTheDocument()
    expect(screen.getAllByText('1')).toHaveLength(1)
  })
})
