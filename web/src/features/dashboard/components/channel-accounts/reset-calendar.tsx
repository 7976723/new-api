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
import { CalendarClock } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { formatDurationShort } from '@/features/dashboard/lib/channel-account-status'
import { toIntlLocale } from '@/i18n/languages'
import { cn } from '@/lib/utils'

// A reading older than this may no longer describe the account.
const STALE_READ_MS = 60 * 60 * 1000

export interface ResetCalendarAccount {
  name: string
  // The next 7-day reset, from the account's quota card.
  resetsAt?: string
  // When that quota card was read.
  readAt?: string
  // Past 7-day resets, from magpie's quota history.
  history?: { at: string; readAt?: string }[]
}

interface ResetEvent {
  name: string
  at: Date
  occurred: boolean
  readAt?: Date
}

type View = 'calendar' | 'week'

// Monday-first weekday index, 0..6.
function weekdayIndex(d: Date): number {
  return (d.getDay() + 6) % 7
}

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString()
}

function readAge(event: ResetEvent, now: number): number | null {
  if (!event.readAt) return null
  return now - event.readAt.getTime()
}

function EventLine(props: { event: ResetEvent; locale?: string; now: number }) {
  const { t } = useTranslation()
  const age = readAge(props.event, props.now)
  const stale = age !== null && age > STALE_READ_MS
  return (
    <div className={cn('flex items-center gap-1', stale && 'text-warning')}>
      <span>
        {props.event.at.toLocaleTimeString(props.locale, {
          hour: '2-digit',
          minute: '2-digit',
        })}
      </span>
      <span>{props.event.name}</span>
      <span className='text-muted-foreground'>
        {props.event.occurred ? t('Occurred') : t('Upcoming')}
      </span>
      {age !== null && (
        <span className={cn(stale ? 'font-medium' : 'text-muted-foreground')}>
          {stale && '⚠ '}
          {t('Quota read {{time}} ago', {
            time: formatDurationShort(age),
          })}
        </span>
      )}
    </div>
  )
}

function EventsCell(props: {
  events: ResetEvent[]
  locale?: string
  highlight?: boolean
  label?: string
  muted?: boolean
  // Today splits the occurred resets from the upcoming ones.
  split?: boolean
  now: number
}) {
  const occurred = props.events.filter((e) => e.occurred).length
  const upcoming = props.events.length - occurred
  const count = props.events.length
  // A cell with a reading older than an hour says so even before the tooltip.
  const stale = props.events.some(
    (e) => e.readAt && props.now - e.readAt.getTime() > STALE_READ_MS
  )
  const cell = (
    <div
      className={cn(
        'flex h-8 flex-col items-center justify-center rounded-md text-[11px] leading-none',
        count > 0 ? 'bg-primary/15 text-primary font-semibold' : 'bg-muted/40',
        props.highlight && 'ring-primary ring-1',
        props.muted && 'opacity-40'
      )}
    >
      {props.label && (
        <span
          className={cn(
            'text-muted-foreground text-[10px] font-normal',
            count > 0 && 'mb-0.5'
          )}
        >
          {props.label}
        </span>
      )}
      {props.split && count > 0 ? (
        <span className='flex items-center gap-1 text-[10px]'>
          <span className='text-success'>{occurred}✓</span>
          <span className='text-primary'>{upcoming}◷</span>
          {stale && <span className='text-warning'>⚠</span>}
        </span>
      ) : (
        count > 0 && <span>{`${count}${stale ? '⚠' : ''}`}</span>
      )}
    </div>
  )
  if (count === 0) return cell
  return (
    <Tooltip>
      <TooltipTrigger render={<div className='cursor-default' />}>
        {cell}
      </TooltipTrigger>
      <TooltipContent>
        <div className='space-y-0.5 text-xs'>
          {props.events.map((e) => (
            <EventLine
              key={`${e.name}-${e.at.getTime()}-${e.occurred}-${e.readAt?.getTime() ?? 0}`}
              event={e}
              locale={props.locale}
              now={props.now}
            />
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

function WeekView(props: {
  events: ResetEvent[]
  locale?: string
  now: number
}) {
  const { t } = useTranslation()
  const now = new Date(props.now)
  const today = weekdayIndex(now)
  // The view shows the current natural week, Monday 00:00 through next Monday 00:00.
  const weekStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - today
  )
  const weekEnd = new Date(
    weekStart.getFullYear(),
    weekStart.getMonth(),
    weekStart.getDate() + 7
  )
  const weekEvents = props.events.filter(
    (e) => e.at >= weekStart && e.at < weekEnd
  )
  const monday = new Date(2024, 0, 1)
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(monday.getTime() + i * 86_400_000)
    return {
      index: i,
      key: String(date.getTime()),
      label: date.toLocaleDateString(props.locale, { weekday: 'narrow' }),
    }
  })
  const halves = [
    { key: 'am', label: t('AM'), pm: false },
    { key: 'pm', label: t('PM'), pm: true },
  ]

  return (
    <div className='grid grid-cols-[auto_repeat(7,minmax(0,1fr))] gap-1'>
      <div />
      {days.map((d) => (
        <div
          key={`weekday-${d.index}`}
          className={cn(
            'text-muted-foreground text-center text-[10px]',
            d.index === today && 'text-primary font-semibold'
          )}
        >
          {d.label}
        </div>
      ))}
      {halves.map((half) => [
        <div
          key={half.key}
          className='text-muted-foreground flex items-center pr-1 text-[10px]'
        >
          {half.label}
        </div>,
        ...days.map((d) => (
          <EventsCell
            key={`${half.key}-${d.key}`}
            locale={props.locale}
            highlight={d.index === today}
            now={props.now}
            events={weekEvents
              .filter(
                (e) =>
                  weekdayIndex(e.at) === d.index &&
                  e.at.getHours() >= 12 === half.pm
              )
              .sort((a, b) => a.at.getTime() - b.at.getTime())}
          />
        )),
      ])}
    </div>
  )
}

function CalendarView(props: { events: ResetEvent[]; locale?: string }) {
  const { t } = useTranslation()
  const now = new Date()
  const first = new Date(now.getFullYear(), now.getMonth(), 1)
  const gridStart = new Date(first)
  gridStart.setDate(1 - weekdayIndex(first))
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0)
  const weeks = Math.ceil((weekdayIndex(first) + last.getDate()) / 7)
  const monday = new Date(2024, 0, 1)

  const eventsOn = (day: Date) =>
    props.events
      .filter((e) => sameDay(e.at, day))
      .sort((a, b) => a.at.getTime() - b.at.getTime())

  return (
    <div className='space-y-1'>
      <div className='text-muted-foreground text-center text-[11px]'>
        {now.toLocaleDateString(props.locale, {
          year: 'numeric',
          month: 'long',
        })}
      </div>
      <div className='grid grid-cols-7 gap-1'>
        {Array.from(
          { length: 7 },
          (_, i) => new Date(monday.getTime() + i * 86_400_000)
        ).map((weekday) => (
          <div
            key={weekday.toDateString()}
            className='text-muted-foreground text-center text-[10px]'
          >
            {weekday.toLocaleDateString(props.locale, { weekday: 'narrow' })}
          </div>
        ))}
        {Array.from({ length: weeks * 7 }, (_, i) => {
          const day = new Date(gridStart)
          day.setDate(gridStart.getDate() + i)
          return day
        }).map((day) => {
          const inMonth = day.getMonth() === now.getMonth()
          return (
            <EventsCell
              key={day.toDateString()}
              locale={props.locale}
              label={String(day.getDate())}
              highlight={sameDay(day, now)}
              muted={!inMonth}
              split={sameDay(day, now)}
              now={now.getTime()}
              events={inMonth ? eventsOn(day) : []}
            />
          )
        })}
      </div>
      <div className='text-muted-foreground flex items-center justify-center gap-2 text-[10px]'>
        <span className='text-success'>✓ {t('Occurred')}</span>
        <span className='text-primary'>◷ {t('Upcoming')}</span>
      </div>
    </div>
  )
}

export function ResetCalendarCard(props: {
  accounts: ResetCalendarAccount[]
  loading?: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [view, setView] = useState<View>('calendar')

  const events = useMemo(() => {
    const parse = (s?: string) => {
      if (!s) return undefined
      const d = new Date(s)
      return Number.isNaN(d.getTime()) ? undefined : d
    }
    return props.accounts.flatMap((a) => {
      const out: ResetEvent[] = []
      for (const h of a.history ?? []) {
        const at = parse(h.at)
        if (!at) continue
        out.push({ name: a.name, at, occurred: true, readAt: parse(h.readAt) })
      }
      const next = parse(a.resetsAt)
      if (next) {
        out.push({
          name: a.name,
          at: next,
          occurred: false,
          readAt: parse(a.readAt),
        })
      }
      return out
    })
  }, [props.accounts])
  const now = Date.now()

  return (
    <div className='bg-card rounded-xl border p-3 sm:p-4'>
      <div className='mb-2 flex items-center justify-between gap-2'>
        <div className='flex items-center gap-1.5 text-sm font-medium'>
          <CalendarClock className='text-muted-foreground size-4' />
          {t('7-day reset calendar')}
        </div>
        <Tabs value={view} onValueChange={(v) => setView(v as View)}>
          <TabsList className='h-7'>
            <TabsTrigger value='calendar' className='px-2 text-xs'>
              {t('Calendar')}
            </TabsTrigger>
            <TabsTrigger value='week' className='px-2 text-xs'>
              {t('By weekday')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {props.loading && <Skeleton className='h-32 w-full' />}
      {!props.loading && view === 'calendar' && (
        <CalendarView events={events} locale={locale} />
      )}
      {!props.loading && view === 'week' && (
        <WeekView events={events} locale={locale} now={now} />
      )}
    </div>
  )
}
