'use client'

import Link from 'next/link'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowRightIcon,
  CheckCircleIcon,
  ClockIcon,
  CoinsIcon,
  CubeIcon,
  GaugeIcon,
  ListChecksIcon,
  PlusIcon,
  RocketLaunchIcon,
  WarningCircleIcon,
  WebhooksLogoIcon,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import { StatusBadge, formatCost, formatRelative } from '@/components/status-badge'
import { useAuth } from '@/lib/auth'
import { nextRuns } from '@/lib/cron'
import {
  platformApi,
  automationsApi,
  type CostSummary,
  type Run,
  type TriggerSchedule,
  type Workspace,
} from '@/lib/platform-api'
import { billingApi, isUnlimited, type BillingState } from '@/lib/billing-api'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { cn } from '@/lib/utils'

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

function monthStartIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
}

function formatNextRun(date: Date): string {
  const diffMs = date.getTime() - Date.now()
  if (diffMs < 60_000) return 'in less than a minute'
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `in ${hours}h ${minutes % 60}m`
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

/* ------------------------------------------------------------------ */
/* Presentational atoms                                                */
/* ------------------------------------------------------------------ */

function StatTile({
  icon: Icon,
  label,
  value,
  valueClassName,
  sub,
  children,
}: {
  icon: React.ComponentType<{ className?: string; weight?: 'fill' | 'bold' }>
  label: string
  value: string
  valueClassName?: string
  sub?: string
  children?: React.ReactNode
}) {
  return (
    <div className="bg-card/60 ring-foreground/10 rounded-2xl p-4 ring-1 backdrop-blur-sm transition-shadow hover:shadow-md">
      <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
        <Icon className="size-3.5 shrink-0" weight="bold" />
        <span className="truncate">{label}</span>
      </div>
      <div
        className={cn('mt-2 truncate font-mono text-2xl font-semibold tabular-nums', valueClassName)}
      >
        {value}
      </div>
      {sub && <div className="text-muted-foreground mt-1 truncate text-xs">{sub}</div>}
      {children}
    </div>
  )
}

function Panel({
  title,
  icon: Icon,
  right,
  children,
  className,
}: {
  title: string
  icon: React.ComponentType<{ className?: string; weight?: 'fill' | 'bold' }>
  right?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section
      className={cn(
        'bg-card/60 ring-foreground/10 flex flex-col rounded-2xl p-4 ring-1 backdrop-blur-sm',
        className,
      )}
    >
      <header className="mb-3 flex items-center justify-between gap-2">
        <div className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs font-medium tracking-wide uppercase">
          <Icon className="size-4 shrink-0" weight="bold" />
          <span className="truncate">{title}</span>
        </div>
        {right && <div className="shrink-0">{right}</div>}
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  )
}

function EmptyCta({
  icon: Icon,
  title,
  body,
  actionLabel,
  href,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  body: string
  actionLabel: string
  href: string
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
      <div className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-2xl">
        <Icon className="size-5" />
      </div>
      <h3 className="mt-1 text-sm font-semibold">{title}</h3>
      <p className="text-muted-foreground max-w-xs text-xs">{body}</p>
      <Button size="sm" className="mt-2" asChild>
        <Link href={href}>
          {actionLabel}
          <ArrowRightIcon />
        </Link>
      </Button>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

function DashboardPageInner() {
  const { user } = useAuth()

  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)

  const [runs, setRuns] = useState<Run[]>([])
  const [schedules, setSchedules] = useState<TriggerSchedule[]>([])
  const [cost, setCost] = useState<CostSummary | null>(null)
  const [billing, setBilling] = useState<BillingState | null>(null)

  /* Which workspace the data currently on screen belongs to. */
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const [fetchedAt, setFetchedAt] = useState<number>(() => 0)
  const [error, setError] = useState<string | null>(null)

  /* Load workspaces once — selection is resolved by useWorkspaceSelection. */
  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => {
        setWorkspaces(workspaces.filter((w) => w.status !== 'DELETED'))
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : 'Failed to load workspaces')
        setWorkspaces([])
      })
  }, [])

  const load = useCallback(async () => {
    if (!workspaceId) return
    try {
      const [runsRes, schedulesRes, costRes, billingRes] = await Promise.all([
        platformApi.listRuns({ workspaceId, limit: 100 }),
        automationsApi.listSchedules(workspaceId),
        platformApi.costSummary({ from: monthStartIso(), groupBy: 'workspace' }).catch(() => null),
        billingApi.get().catch(() => null),
      ])
      setRuns(runsRes.runs)
      setSchedules(schedulesRes.schedules)
      if (costRes) setCost(costRes)
      if (billingRes) setBilling(billingRes)
      setError(null)
      setFetchedAt(Date.now())
      setLoadedFor(workspaceId)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to refresh overview')
      setLoadedFor(workspaceId)
    }
  }, [workspaceId])

  /* Immediate fetch + light 15s poll while the tab is visible. */
  useEffect(() => {
    if (!workspaceId) return
    const kickoff = setTimeout(() => void load(), 0)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, 15_000)
    return () => {
      clearTimeout(kickoff)
      clearInterval(timer)
    }
  }, [workspaceId, load])

  /* ---- Aggregations ---- */
  const stats = useMemo(() => {
    const cutoff = fetchedAt - SEVEN_DAYS_MS
    const week = runs.filter((r) => new Date(r.createdAt).getTime() >= cutoff)
    const finished = week.filter((r) =>
      ['SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED'].includes(r.status),
    )
    const succeeded = week.filter((r) => r.status === 'SUCCEEDED').length
    return {
      runs7d: week.length,
      successRate: finished.length ? Math.round((succeeded / finished.length) * 100) : null,
    }
  }, [runs, fetchedAt])

  const activeWorkspaces = (workspaces ?? []).filter((w) => w.status === 'RUNNING').length
  const monthCost = cost?.totals.costUsd ?? 0
  const spendCap = billing?.entitlements.monthlySpendCapUsd ?? null
  const capUnlimited = spendCap !== null && isUnlimited(spendCap)
  const spendPct =
    spendCap !== null && !capUnlimited && spendCap > 0
      ? Math.min(100, Math.round((monthCost / spendCap) * 100))
      : null

  const recentRuns = runs.slice(0, 8)
  const activeSchedules = schedules.filter((s) => s.enabled)

  const today = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date())

  const noWorkspace = workspaces !== null && workspaces.length === 0
  const ready = noWorkspace || (workspaceId !== '' && loadedFor === workspaceId)

  /* ---- Loading ---- */
  if (!ready) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-72" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Skeleton className="h-80 rounded-2xl lg:col-span-2" />
          <Skeleton className="h-80 rounded-2xl" />
        </div>
      </div>
    )
  }

  return (
    <Reveal className="space-y-6">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-3" data-reveal>
        <div>
          <p className="text-muted-foreground text-sm">{today}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            {greeting()}, {user?.name?.split(' ')[0]}
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Your agents are working for you — here is what happened.
          </p>
        </div>
        {workspaces && workspaces.length > 1 && (
          <Select value={workspaceId} onValueChange={setWorkspaceId}>
            <SelectTrigger className="w-52">
              <CubeIcon className="size-4" />
              <SelectValue placeholder="Workspace" />
            </SelectTrigger>
            <SelectContent>
              {workspaces.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </header>

      {error && (
        <div
          className="flex items-center gap-2 rounded-xl bg-red-500/10 px-4 py-2.5 text-sm text-red-600 dark:text-red-400"
          data-reveal
        >
          <WarningCircleIcon className="size-4 shrink-0" />
          {error}
        </div>
      )}

      {noWorkspace ? (
        <div
          className="bg-card/60 ring-foreground/10 flex min-h-[24rem] flex-col items-center justify-center gap-2 rounded-2xl text-center ring-1"
          data-reveal
        >
          <div className="bg-primary/10 text-primary flex size-14 items-center justify-center rounded-2xl">
            <RocketLaunchIcon className="size-7" />
          </div>
          <h2 className="mt-2 text-lg font-semibold">Put your first agent to work</h2>
          <p className="text-muted-foreground max-w-sm text-sm">
            Create a workspace to launch your agents — their runs, costs and
            automations will show up right here.
          </p>
          <Button className="mt-4" asChild>
            <Link href="/dashboard/workspaces">
              <PlusIcon />
              Create a workspace
            </Link>
          </Button>
        </div>
      ) : (
        <>
          {/* Stats row */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-reveal>
            <StatTile
              icon={ListChecksIcon}
              label="Runs (7 days)"
              value={String(stats.runs7d)}
              sub={stats.runs7d === 0 ? 'No runs this week' : 'in this workspace'}
            />
            <StatTile
              icon={CheckCircleIcon}
              label="Success rate"
              value={stats.successRate === null ? '—' : `${stats.successRate}%`}
              sub={stats.successRate === null ? 'No finished runs yet' : 'last 7 days'}
            />
            <StatTile
              icon={CoinsIcon}
              label="Cost this month"
              value={formatCost(monthCost)}
              sub={
                spendCap === null
                  ? 'across all workspaces'
                  : capUnlimited
                    ? 'no spend cap on your plan'
                    : `of ${formatCost(spendCap)} plan cap`
              }
            >
              {spendPct !== null && (
                <div className="mt-2 flex items-center gap-2">
                  <Progress
                    value={spendPct}
                    className={cn(
                      'h-1.5',
                      spendPct >= 90 && '[&_[data-slot=progress-indicator]]:bg-red-500!',
                    )}
                  />
                  <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">
                    {spendPct}%
                  </span>
                </div>
              )}
            </StatTile>
            <StatTile
              icon={CubeIcon}
              label="Active workspaces"
              value={`${activeWorkspaces}/${workspaces?.length ?? 0}`}
              valueClassName={
                activeWorkspaces === 0 && (workspaces?.length ?? 0) > 0
                  ? 'text-amber-600 dark:text-amber-500'
                  : undefined
              }
              sub={activeWorkspaces === 0 ? 'All workspaces stopped' : 'running now'}
            />
          </div>

          {/* Activity + Automations */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-reveal>
            <Panel
              title="Recent activity"
              icon={ListChecksIcon}
              className="lg:col-span-2"
              right={
                recentRuns.length > 0 ? (
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="sm" asChild>
                      <Link href="/dashboard/cockpit">
                        <GaugeIcon />
                        Live view
                      </Link>
                    </Button>
                    <Button variant="ghost" size="sm" asChild>
                      <Link href="/dashboard/runs">
                        All runs
                        <ArrowRightIcon />
                      </Link>
                    </Button>
                  </div>
                ) : null
              }
            >
              {recentRuns.length === 0 ? (
                <EmptyCta
                  icon={RocketLaunchIcon}
                  title="Launch your first agent"
                  body="Open your workspace, pick an agent and give it a task — its run will land here in real time."
                  actionLabel="Go to workspace"
                  href={`/dashboard/workspaces/${workspaceId}`}
                />
              ) : (
                <ul className="divide-border/60 -mx-1 divide-y">
                  {recentRuns.map((run) => (
                    <li key={run.id}>
                      <Link
                        href={`/dashboard/runs/${run.id}`}
                        className="hover:bg-muted/50 flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors"
                      >
                        <StatusBadge status={run.status} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">
                            {run.agentName ?? 'Agent'}
                          </div>
                          <div className="text-muted-foreground truncate text-xs">
                            {run.input}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-xs tabular-nums">
                            {formatCost(run.costUsd)}
                          </div>
                          <div className="text-muted-foreground text-[11px]">
                            {formatRelative(run.createdAt)}
                          </div>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel
              title="Upcoming automations"
              icon={WebhooksLogoIcon}
              right={
                activeSchedules.length > 0 ? (
                  <Button variant="ghost" size="sm" asChild>
                    <Link href="/dashboard/automations">
                      Manage
                      <ArrowRightIcon />
                    </Link>
                  </Button>
                ) : null
              }
            >
              {activeSchedules.length === 0 ? (
                <EmptyCta
                  icon={ClockIcon}
                  title="Put your agents on a schedule"
                  body="Create a cron schedule or a webhook and your agents will run on their own — even while you sleep."
                  actionLabel="Set up an automation"
                  href="/dashboard/automations"
                />
              ) : (
                <ul className="space-y-2">
                  {activeSchedules.slice(0, 6).map((schedule) => {
                    const next = nextRuns(schedule.cron, 1)[0]
                    return (
                      <li
                        key={schedule.id}
                        className="bg-background/40 ring-foreground/10 rounded-xl p-2.5 ring-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">{schedule.name}</span>
                          <code className="text-muted-foreground shrink-0 font-mono text-[11px]">
                            {schedule.cron}
                          </code>
                        </div>
                        <div className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs">
                          <ClockIcon className="size-3.5 shrink-0" />
                          {next ? `Next run ${formatNextRun(next)}` : 'Next run not scheduled'}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </Panel>
          </div>
        </>
      )}
    </Reveal>
  )
}

export default function DashboardPage() {
  return (
    <Suspense>
      <DashboardPageInner />
    </Suspense>
  )
}
