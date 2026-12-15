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
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Gauge,
  Loader2,
  Users,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { getChannelAccountUsage } from '@/features/dashboard/api'
import { TIME_RANGE_PRESETS } from '@/features/dashboard/constants'
import {
  FIVE_HOUR_WINDOW,
  STALE_READ_MS,
  WEEKLY_WINDOW,
  formatDurationShort,
  getAccountStatus,
  type AccountStatus,
} from '@/features/dashboard/lib/channel-account-status'
import type {
  ChannelAccountQuotaWindow,
  ChannelAccountUsageAccount,
} from '@/features/dashboard/types'
import { formatCompactNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { StatCard } from '../ui/stat-card'
import { ResetCalendarCard } from './reset-calendar'

const QUOTA_WARNING_USED = 60
const QUOTA_CRITICAL_USED = 85

type SortKey = 'calls' | 'fiveHour' | 'weekly'

interface AccountRow extends ChannelAccountUsageAccount {
  channel: string
  displayName: string
  fiveHour?: ChannelAccountQuotaWindow
  weekly?: ChannelAccountQuotaWindow
  status: AccountStatus
}

function windowUsed(w?: ChannelAccountQuotaWindow): number | null {
  if (!w) return null
  if (w.unlimited) return 0
  return Math.max(0, Math.min(100, w.used))
}

function usedToneClass(used: number): string {
  if (used >= QUOTA_CRITICAL_USED) return 'bg-destructive'
  if (used >= QUOTA_WARNING_USED) return 'bg-warning'
  return 'bg-success'
}

function formatResetIn(resetsAt: string, now: number): string {
  return formatDurationShort(new Date(resetsAt).getTime() - now)
}

function formatCalls(value: number): string {
  return value >= 10_000 ? formatCompactNumber(value) : value.toLocaleString()
}

function QuotaCell(props: {
  window?: ChannelAccountQuotaWindow
  blocked?: boolean
}) {
  const { t } = useTranslation()
  if (!props.window) {
    return <span className='text-muted-foreground text-xs'>—</span>
  }
  const used = windowUsed(props.window) ?? 0
  const resetsAt = props.window.resets_at

  return (
    <div
      className={cn(
        'flex min-w-36 flex-col gap-1',
        props.blocked && 'opacity-50'
      )}
    >
      <div className='flex items-center gap-2'>
        <div className='bg-muted h-2 flex-1 overflow-hidden rounded-full'>
          <div
            className={cn('h-full rounded-full', usedToneClass(used))}
            style={{ width: `${props.window.unlimited ? 100 : 100 - used}%` }}
          />
        </div>
        <span className='w-14 text-right text-xs font-medium tabular-nums'>
          {props.window.unlimited
            ? t('Unlimited')
            : t('{{percent}}% left', { percent: Math.round(100 - used) })}
        </span>
      </div>
      {resetsAt && (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className='text-muted-foreground w-fit text-[11px] tabular-nums' />
            }
          >
            {t('Resets in {{time}}', {
              time: formatResetIn(resetsAt, Date.now()),
            })}
          </TooltipTrigger>
          <TooltipContent>{new Date(resetsAt).toLocaleString()}</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}

type SortDir = 'asc' | 'desc'

function SortableHead(props: {
  label: string
  sortKey: SortKey
  active: SortKey
  dir: SortDir
  onSort: (key: SortKey) => void
  className?: string
}) {
  const isActive = props.active === props.sortKey
  let ariaSort: 'ascending' | 'descending' | 'none' = 'none'
  if (isActive) ariaSort = props.dir === 'desc' ? 'descending' : 'ascending'
  let icon = <ArrowUpDown className='size-3.5 opacity-50' />
  if (isActive) {
    icon =
      props.dir === 'desc' ? (
        <ArrowDown className='text-primary size-3.5' />
      ) : (
        <ArrowUp className='text-primary size-3.5' />
      )
  }
  return (
    <TableHead
      className={cn(
        'hover:bg-muted/60 cursor-pointer select-none',
        isActive && 'text-foreground font-semibold',
        props.className
      )}
      onClick={() => props.onSort(props.sortKey)}
      aria-sort={ariaSort}
    >
      <span className='inline-flex items-center gap-1'>
        {props.label}
        {icon}
      </span>
    </TableHead>
  )
}

function AccountStatusNote(props: { row: AccountRow; now: number }) {
  const { t } = useTranslation()
  const status = props.row.status
  const readAt = new Date(props.row.read_at ?? '').getTime()
  const stale = Number.isFinite(readAt) && props.now - readAt > STALE_READ_MS
  let reason: string | null = null
  if (status.state === 'blocked') {
    const block = status.block
    const time = block.resetsAt ? formatResetIn(block.resetsAt, props.now) : '—'
    if (block.kind === 'weekly_full') {
      reason = t('Blocked: 7-day limit reached, resets in {{time}}', { time })
    } else if (block.kind === 'five_hour_full') {
      reason = t('Blocked: 5-hour limit reached, resets in {{time}}', { time })
    } else if (block.kind === 'cap_reached') {
      reason = t('Blocked: at its {{cap}}% cap ({{used}}% used)', {
        cap: block.cap,
        used: Math.round(block.used),
      })
    } else if (block.kind === 'cap_near') {
      reason = t('Held near its {{cap}}% cap ({{used}}% used)', {
        cap: block.cap,
        used: Math.round(block.used),
      })
    }
  }
  if (!reason && !stale) return null
  return (
    <div className='pl-6 text-[11px] leading-tight'>
      {reason && <div className='text-destructive'>{reason}</div>}
      {stale && (
        <div className='text-warning'>
          {t('Quota read {{time}} ago', {
            time: formatDurationShort(props.now - readAt),
          })}
        </div>
      )}
    </div>
  )
}

function sortValue(row: AccountRow, key: SortKey): number | null {
  if (key === 'calls') return row.calls
  const used = windowUsed(key === 'fiveHour' ? row.fiveHour : row.weekly)
  return used === null ? null : 100 - used
}

function poolRemaining(
  rows: AccountRow[],
  pick: (row: AccountRow) => ChannelAccountQuotaWindow | undefined,
  total?: number
): number | null {
  const windows = rows
    .map(pick)
    .filter((w): w is ChannelAccountQuotaWindow => w !== undefined)
  const divisor = total ?? windows.length
  if (divisor === 0) return null
  const sum = windows.reduce(
    (s, w) => s + (w.unlimited ? 100 : Math.max(0, Math.min(100, w.remaining))),
    0
  )
  return sum / divisor
}

function remainingToneClass(remaining: number): string {
  return usedToneClass(100 - remaining)
}

function remainingStrokeClass(remaining: number): string {
  const used = 100 - remaining
  if (used >= QUOTA_CRITICAL_USED) return 'stroke-destructive'
  if (used >= QUOTA_WARNING_USED) return 'stroke-warning'
  return 'stroke-success'
}

const GAUGE_RADIUS = 80
const GAUGE_ARC = Math.PI * GAUGE_RADIUS

function PoolGauge(props: {
  title: string
  remaining: number | null
  usable: number
  total: number
  allAccounts?: boolean
  loading: boolean
}) {
  const { t } = useTranslation()
  const value = props.remaining ?? 0
  const offset = GAUGE_ARC * (1 - value / 100)
  const note = props.allAccounts
    ? t('Average 7-day remaining of all {{total}} accounts', {
        total: props.total,
      })
    : t(
        '{{usable}} usable accounts hold {{percent}}% of the quota of all {{total}} accounts',
        {
          usable: props.usable,
          total: props.total,
          percent: Math.round(value),
        }
      )

  return (
    <div className='bg-card flex flex-col items-center rounded-xl border p-4'>
      <div className='text-muted-foreground self-start text-sm font-medium'>
        {props.title}
      </div>
      {props.loading ? (
        <Skeleton className='mt-3 h-28 w-52' />
      ) : (
        <div className='relative mt-2 w-56'>
          <svg viewBox='0 0 200 110' className='w-full'>
            <path
              d='M 20 100 A 80 80 0 0 1 180 100'
              fill='none'
              strokeWidth='16'
              strokeLinecap='round'
              className='stroke-muted'
            />
            {props.remaining !== null && (
              <path
                d='M 20 100 A 80 80 0 0 1 180 100'
                fill='none'
                strokeWidth='16'
                strokeLinecap='round'
                strokeDasharray={GAUGE_ARC}
                strokeDashoffset={offset}
                className={cn(
                  'transition-all duration-700',
                  remainingStrokeClass(value)
                )}
              />
            )}
          </svg>
          <div className='absolute inset-x-0 bottom-0 flex flex-col items-center'>
            <span className='font-mono text-3xl font-semibold tabular-nums'>
              {props.remaining === null
                ? '—'
                : t('{{percent}}% left', { percent: Math.round(value) })}
            </span>
          </div>
        </div>
      )}
      {!props.loading && (
        <span className='text-muted-foreground mt-2 text-center text-xs'>
          {note}
        </span>
      )}
    </div>
  )
}

function PoolQuotaCell(props: {
  remaining: number | null
  usable: number
  total: number
}) {
  const { t } = useTranslation()
  if (props.remaining === null) {
    return (
      <span
        className={cn(
          'text-xs',
          props.total > 0
            ? 'text-destructive font-medium'
            : 'text-muted-foreground'
        )}
      >
        {props.total > 0 ? t('No usable account') : '—'}
      </span>
    )
  }
  return (
    <div className='flex min-w-36 flex-col gap-1'>
      <div className='flex items-center gap-2'>
        <div className='bg-muted h-2 flex-1 overflow-hidden rounded-full'>
          <div
            className={cn(
              'h-full rounded-full',
              remainingToneClass(props.remaining)
            )}
            style={{ width: `${props.remaining}%` }}
          />
        </div>
        <span className='w-14 text-right text-xs font-semibold tabular-nums'>
          {t('{{percent}}% left', { percent: Math.round(props.remaining) })}
        </span>
      </div>
      <span className='text-muted-foreground text-[11px]'>
        {t('Average of the {{usable}}/{{total}} usable accounts', {
          usable: props.usable,
          total: props.total,
        })}
      </span>
    </div>
  )
}

function ChannelGroupRow(props: {
  channel: string
  rows: AccountRow[]
  expanded: boolean
  onToggle: () => void
}) {
  const { t } = useTranslation()
  const calls = props.rows.reduce((s, r) => s + r.calls, 0)
  const errors = props.rows.reduce((s, r) => s + r.errors, 0)
  const providers = [...new Set(props.rows.map((r) => r.provider))].join(' / ')
  const known = props.rows.filter((r) => r.status.state !== 'unknown')
  const usable = known.filter((r) => r.status.state === 'usable')
  return (
    <TableRow
      className='bg-muted/40 hover:bg-muted/60 cursor-pointer select-none'
      onClick={props.onToggle}
      aria-expanded={props.expanded}
    >
      <TableCell className='bg-muted/40 sticky left-0 z-10'>
        <div className='flex items-center gap-1.5'>
          <ChevronRight
            className={cn(
              'text-muted-foreground size-4 shrink-0 transition-transform',
              props.expanded && 'rotate-90'
            )}
          />
          <span className='text-sm font-semibold'>{props.channel}</span>
        </div>
        <div className='text-muted-foreground pl-6 text-xs'>
          {t('{{usable}}/{{total}} accounts usable', {
            usable: usable.length,
            total: known.length,
          })}
        </div>
      </TableCell>
      <TableCell className='text-muted-foreground text-xs'>
        {providers}
      </TableCell>
      <TableCell className='text-right text-sm font-semibold tabular-nums'>
        {formatCalls(calls)}
        {errors > 0 && (
          <span className='text-destructive ml-1 text-xs font-normal'>
            {t('{{count}} errors', { count: errors })}
          </span>
        )}
      </TableCell>
      <TableCell>
        <PoolQuotaCell
          remaining={poolRemaining(usable, (r) => r.fiveHour)}
          usable={usable.length}
          total={known.length}
        />
      </TableCell>
      <TableCell>
        <PoolQuotaCell
          remaining={poolRemaining(usable, (r) => r.weekly)}
          usable={usable.length}
          total={known.length}
        />
      </TableCell>
    </TableRow>
  )
}

function AccountsTable(props: {
  rows: AccountRow[]
  isLoading: boolean
  now: number
}) {
  const { t } = useTranslation()
  const [sortKey, setSortKey] = useState<SortKey>('calls')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggleGroup = (channel: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(channel)) next.delete(channel)
      else next.add(channel)
      return next
    })
  }
  const onSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir(sortDir === 'desc' ? 'asc' : 'desc')
      return
    }
    setSortKey(key)
    setSortDir(key === 'fiveHour' || key === 'weekly' ? 'asc' : 'desc')
  }

  const sorted = useMemo(
    () =>
      [...props.rows].sort((a, b) => {
        const av = sortValue(a, sortKey)
        const bv = sortValue(b, sortKey)
        // Rows without the window sort last in both directions.
        if (av === null || bv === null) {
          return (av === null ? 1 : 0) - (bv === null ? 1 : 0)
        }
        return (bv - av) * (sortDir === 'desc' ? 1 : -1)
      }),
    [props.rows, sortKey, sortDir]
  )
  const groups = useMemo(() => {
    const byChannel = new Map<string, AccountRow[]>()
    for (const row of sorted) {
      byChannel.set(row.channel, [...(byChannel.get(row.channel) ?? []), row])
    }
    const order = [...new Set(props.rows.map((r) => r.channel))]
    return order.map((channel) => ({
      channel,
      rows: byChannel.get(channel) ?? [],
    }))
  }, [sorted, props.rows])

  if (props.isLoading) {
    return <Skeleton className='h-64 w-full rounded-xl' />
  }

  if (props.rows.length === 0) {
    return (
      <p className='text-muted-foreground py-6 text-center text-sm'>
        {t('No consumption in this period')}
      </p>
    )
  }

  return (
    <div className='bg-card overflow-x-auto rounded-xl border'>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className='bg-card sticky left-0 z-10'>
              {t('Account')}
            </TableHead>
            <TableHead>{t('Type')}</TableHead>
            <SortableHead
              label={t('Calls')}
              sortKey='calls'
              active={sortKey}
              dir={sortDir}
              onSort={onSort}
              className='text-right'
            />
            <SortableHead
              label={t('5-hour quota left')}
              sortKey='fiveHour'
              active={sortKey}
              dir={sortDir}
              onSort={onSort}
            />
            <SortableHead
              label={t('7-day quota left')}
              sortKey='weekly'
              active={sortKey}
              dir={sortDir}
              onSort={onSort}
            />
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((group) => [
            <ChannelGroupRow
              key={`group-${group.channel}`}
              channel={group.channel}
              rows={group.rows}
              expanded={expanded.has(group.channel)}
              onToggle={() => toggleGroup(group.channel)}
            />,
            ...(expanded.has(group.channel) ? group.rows : []).map((row) => (
              <TableRow key={`${row.channel}|${row.provider}|${row.account}`}>
                <TableCell className='bg-card sticky left-0 z-10 max-w-64'>
                  <div className='truncate pl-6 text-sm font-medium'>
                    {row.displayName}
                  </div>
                  <AccountStatusNote row={row} now={props.now} />
                </TableCell>
                <TableCell className='text-muted-foreground text-xs'>
                  {row.provider}
                </TableCell>
                <TableCell className='text-right text-sm tabular-nums'>
                  {formatCalls(row.calls)}
                  {row.errors > 0 && (
                    <span className='text-destructive ml-1 text-xs'>
                      {t('{{count}} errors', { count: row.errors })}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <QuotaCell
                    window={row.fiveHour}
                    blocked={row.status.state === 'blocked'}
                  />
                </TableCell>
                <TableCell>
                  <QuotaCell
                    window={row.weekly}
                    blocked={row.status.state === 'blocked'}
                  />
                </TableCell>
              </TableRow>
            )),
          ])}
        </TableBody>
      </Table>
    </div>
  )
}

interface ChannelAccountsChartsProps {
  selectedRangeDays: number
  onSelectedRangeDaysChange: (days: number) => void
}

export function ChannelAccountsCharts(props: ChannelAccountsChartsProps) {
  const { t } = useTranslation()
  const period = `${props.selectedRangeDays}d`

  const { data, isLoading, dataUpdatedAt } = useQuery({
    queryKey: ['dashboard', 'channel-account-usage', period],
    queryFn: () => getChannelAccountUsage({ period }),
    select: (res) => (res.success ? res.data : []),
    staleTime: 60_000,
    refetchInterval: 60_000,
  })

  const channels = useMemo(() => data ?? [], [data])
  const failed = channels.filter((c) => c.error)

  const rows = useMemo<AccountRow[]>(
    () =>
      channels.flatMap((channel) =>
        channel.providers.flatMap((group) => {
          return group.accounts.map((account) => ({
            ...account,
            channel: channel.name,
            displayName: account.account,
            fiveHour: account.windows?.find((w) => w.name === FIVE_HOUR_WINDOW),
            weekly: account.windows?.find((w) => w.name === WEEKLY_WINDOW),
            status: getAccountStatus(account, dataUpdatedAt),
          }))
        })
      ),
    [channels, dataUpdatedAt]
  )

  const totalCalls = rows.reduce((s, r) => s + r.calls, 0)
  const totalErrors = rows.reduce((s, r) => s + r.errors, 0)
  const known = rows.filter((r) => r.status.state !== 'unknown')
  const usableRows = known.filter((r) => r.status.state === 'usable')
  const blockedCounts = { fiveHour: 0, weekly: 0, cap: 0 }
  for (const row of known) {
    if (row.status.state !== 'blocked') continue
    const kind = row.status.block.kind
    if (kind === 'five_hour_full') blockedCounts.fiveHour += 1
    else if (kind === 'weekly_full') blockedCounts.weekly += 1
    else blockedCounts.cap += 1
  }
  const blockedTotal = known.length - usableRows.length
  const blockedReasons = [
    blockedCounts.fiveHour > 0 &&
      t('{{count}} with the 5-hour window used up', {
        count: blockedCounts.fiveHour,
      }),
    blockedCounts.weekly > 0 &&
      t('{{count}} with the 7-day window used up', {
        count: blockedCounts.weekly,
      }),
    blockedCounts.cap > 0 &&
      t('{{count}} held by their own cap', { count: blockedCounts.cap }),
  ]
    .filter(Boolean)
    .join(' · ')
  const blockedSummary =
    usableRows.length === 0
      ? t('All {{count}} accounts are unusable: {{reasons}}', {
          count: blockedTotal,
          reasons: blockedReasons,
        })
      : t('{{count}} more unusable: {{reasons}}', {
          count: blockedTotal,
          reasons: blockedReasons,
        })
  const earliestBack = known
    .flatMap((r) =>
      r.status.state === 'blocked' && r.status.block.resetsAt
        ? [new Date(r.status.block.resetsAt).getTime()]
        : []
    )
    .filter((ms) => ms > dataUpdatedAt)
    .sort((a, b) => a - b)[0]
  const tightCount = rows.filter((r) =>
    [windowUsed(r.fiveHour), windowUsed(r.weekly)].some(
      (used) => used !== null && used >= QUOTA_CRITICAL_USED
    )
  ).length

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <Tabs
          value={String(props.selectedRangeDays)}
          onValueChange={(value) =>
            props.onSelectedRangeDaysChange(Number(value))
          }
          className='shrink-0'
        >
          <TabsList>
            {TIME_RANGE_PRESETS.map((preset) => (
              <TabsTrigger
                key={preset.days}
                value={String(preset.days)}
                className='px-2.5 text-xs'
              >
                {t(preset.label)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className='text-muted-foreground flex items-center gap-1.5 text-xs'>
          {isLoading && <Loader2 className='size-3.5 animate-spin' />}
          {dataUpdatedAt > 0 &&
            t('Data as of {{time}}', {
              time: new Date(dataUpdatedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              }),
            })}
        </div>
      </div>

      <p className='text-muted-foreground text-xs'>
        {t(
          'All quota percentages are what is left. Green: more than {{ok}}% left; yellow: {{low}}–{{ok}}% left; red: less than {{low}}% left.',
          { ok: 100 - QUOTA_WARNING_USED, low: 100 - QUOTA_CRITICAL_USED }
        )}
      </p>
      {!isLoading && known.length > 0 && usableRows.length === 0 && (
        <Alert variant='destructive'>
          <AlertTriangle />
          <AlertTitle>{t('No account can take requests now')}</AlertTitle>
          {earliestBack !== undefined && (
            <AlertDescription>
              {t('The first one is back in {{time}}', {
                time: formatDurationShort(earliestBack - dataUpdatedAt),
              })}
            </AlertDescription>
          )}
        </Alert>
      )}
      <div className='grid gap-3 sm:grid-cols-2'>
        <PoolGauge
          title={t('Pool 5-hour quota remaining')}
          remaining={poolRemaining(usableRows, (r) => r.fiveHour, known.length)}
          usable={usableRows.length}
          total={known.length}
          loading={isLoading}
        />
        <PoolGauge
          title={t('Pool 7-day quota remaining')}
          remaining={poolRemaining(known, (r) => r.weekly)}
          usable={usableRows.length}
          total={known.length}
          allAccounts
          loading={isLoading}
        />
      </div>
      {!isLoading && blockedTotal > 0 && (
        <p className='text-muted-foreground text-sm'>{blockedSummary}</p>
      )}

      <div className='grid gap-3 sm:grid-cols-2 xl:grid-cols-4'>
        <div className='bg-card rounded-xl border p-3 sm:p-4'>
          <StatCard
            title={t('Total calls')}
            value={formatCalls(totalCalls)}
            description={t('{{count}} errors', { count: totalErrors })}
            icon={Activity}
            tone='accent-2'
            loading={isLoading}
          />
        </div>
        <div className='bg-card rounded-xl border p-3 sm:p-4'>
          <StatCard
            title={t('Usable accounts')}
            value={`${usableRows.length} / ${known.length}`}
            description={t('Across all channels')}
            icon={Users}
            tone='accent-3'
            iconTone={
              known.length > 0 && usableRows.length === 0
                ? 'destructive'
                : undefined
            }
            loading={isLoading}
          />
        </div>
        <div className='bg-card rounded-xl border p-3 sm:p-4'>
          <StatCard
            title={t('Quota-tight accounts')}
            value={tightCount}
            description={t('Any window used ≥ {{percent}}%', {
              percent: QUOTA_CRITICAL_USED,
            })}
            icon={tightCount > 0 ? AlertTriangle : Gauge}
            tone='accent-1'
            iconTone={tightCount > 0 ? 'destructive' : 'success'}
            loading={isLoading}
          />
        </div>
        <ResetCalendarCard
          accounts={rows.map((r) => ({
            name: r.displayName,
            resetsAt: r.weekly?.resets_at,
            readAt: r.read_at,
            history: r.weekly_resets?.map((x) => ({
              at: x.at,
              readAt: x.read_at,
            })),
          }))}
          loading={isLoading}
        />
      </div>

      {failed.map((channel) => (
        <Alert key={channel.name}>
          <AlertTriangle className='text-warning' />
          <AlertTitle>
            {t('Channel {{name}} read failed', { name: channel.name })}
          </AlertTitle>
          <AlertDescription>{channel.error}</AlertDescription>
        </Alert>
      ))}

      <AccountsTable rows={rows} isLoading={isLoading} now={dataUpdatedAt} />
    </div>
  )
}
