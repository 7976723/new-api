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
import { toIntlLocale } from '@/i18n/languages'
import { cn } from '@/lib/utils'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

export interface ResetCalendarAccount {
  name: string
  resetsAt?: string
}

interface ResetEvent {
  name: string
  at: Date
}

type View = 'calendar' | 'week'

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

// Monday-first weekday index, 0..6.
function weekdayIndex(d: Date): number {
  return (d.getDay() + 6) % 7
}

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString()
}

function EventsCell(props: {
  events: ResetEvent[]
  locale?: string
  highlight?: boolean
  label?: string
  muted?: boolean
}) {
  const count = props.events.length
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
      {count > 0 && <span>{count}</span>}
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
            <div key={`${e.name}-${e.at.getTime()}`}>
              {e.at.toLocaleTimeString(props.locale, {
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              {e.name}
            </div>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

function WeekView(props: { events: ResetEvent[]; locale?: string }) {
  const { t } = useTranslation()
  const today = weekdayIndex(new Date())
  const monday = new Date(2024, 0, 1)
  const days = Array.from({ length: 7 }, (_, i) => ({
    index: i,
    label: new Date(monday.getTime() + i * 86_400_000).toLocaleDateString(
      props.locale,
      { weekday: 'narrow' }
    ),
  }))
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
        ...days.map(({ index: i }) => (
          <EventsCell
            key={`${half.key}-${i}`}
            locale={props.locale}
            highlight={i === today}
            events={props.events
              .filter(
                (e) =>
                  weekdayIndex(e.at) === i && e.at.getHours() >= 12 === half.pm
              )
              .sort((a, b) => a.at.getTime() - b.at.getTime())}
          />
        )),
      ])}
    </div>
  )
}

function CalendarView(props: { events: ResetEvent[]; locale?: string }) {
  const now = new Date()
  const first = new Date(now.getFullYear(), now.getMonth(), 1)
  const gridStart = new Date(first)
  gridStart.setDate(1 - weekdayIndex(first))
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0)
  const weeks = Math.ceil((weekdayIndex(first) + last.getDate()) / 7)
  const monday = new Date(2024, 0, 1)

  // A 7-day window comes back every 7 days, so each known reset repeats weekly.
  const occurrences = (day: Date) => {
    const start = day.getTime()
    const end = start + 86_400_000
    return props.events
      .flatMap((e) => {
        const shift = Math.floor((start - e.at.getTime()) / WEEK_MS) + 1
        const at = new Date(e.at.getTime() + shift * WEEK_MS)
        const prev = new Date(at.getTime() - WEEK_MS)
        return [prev, at]
          .filter((d) => d.getTime() >= start && d.getTime() < end)
          .map((d) => ({ name: e.name, at: d }))
      })
      .sort((a, b) => a.at.getTime() - b.at.getTime())
  }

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
              muted={!inMonth || day < startOfDay(now)}
              events={inMonth && day >= startOfDay(now) ? occurrences(day) : []}
            />
          )
        })}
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

  const events = useMemo(
    () =>
      props.accounts.flatMap((a) => {
        if (!a.resetsAt) return []
        const at = new Date(a.resetsAt)
        return Number.isNaN(at.getTime()) ? [] : [{ name: a.name, at }]
      }),
    [props.accounts]
  )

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
        <WeekView events={events} locale={locale} />
      )}
    </div>
  )
}
