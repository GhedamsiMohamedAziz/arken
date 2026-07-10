'use client'

import Link from 'next/link'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowsClockwiseIcon,
  BroadcastIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  ClockIcon,
  CoinsIcon,
  FlowArrowIcon,
  GaugeIcon,
  LightningIcon,
  ListChecksIcon,
  PlugsConnectedIcon,
  PlusIcon,
  RobotIcon,
  StackIcon,
  WarningCircleIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  platformApi,
  phase2Api,
  type Agent,
  type Run,
  type RunStatus,
  type WorkflowExecution,
  type MCPServer,
  type CostSummary,
  type Workspace,
} from '@/lib/platform-api'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { cn } from '@/lib/utils'

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

function fmtCost(n: number): string {
  if (n === 0) return '$0'
  if (n < 0.01) return `$${n.toFixed(4)}`
  return `$${n.toFixed(2)}`
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  return `${m}m ${Math.round(s % 60)}s`
}

function timeAgo(iso: string): string {
  const sec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 5) return 'now'
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

function durationOf(a: string | null, b: string | null): number | null {
  if (!a || !b) return null
  return new Date(b).getTime() - new Date(a).getTime()
}

const ROLE_LABEL: Record<string, string> = {
  PLANNER: 'Planner',
  DEVELOPER: 'Developer',
  QA: 'QA Engineer',
  REVIEWER: 'Reviewer',
  MARKETING: 'Marketing',
  CUSTOM: 'Custom',
}

const MCP_TYPE_LABEL: Record<string, string> = {
  FILESYSTEM: 'Filesystem',
  GITHUB: 'GitHub',
  SLACK: 'Slack',
  GOOGLE: 'Google',
  HTTP: 'HTTP',
  BROWSER: 'Browser',
}

/* ------------------------------------------------------------------ */
/* Small presentational atoms                                          */
/* ------------------------------------------------------------------ */

function LiveDot({ active, className }: { active?: boolean; className?: string }) {
  return (
    <span className={cn('relative flex size-2', className)}>
      {active && (
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
      )}
      <span
        className={cn(
          'relative inline-flex size-2 rounded-full',
          active ? 'bg-blue-500' : 'bg-zinc-400',
        )}
      />
    </span>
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
  icon: React.ComponentType<{ className?: string; weight?: 'fill' | 'bold' | 'regular' }>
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

/* Tokens-per-run mini bar chart (real values, oldest → newest). */
function TokenBars({ runs }: { runs: Run[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const series = useMemo(
    () =>
      [...runs]
        .reverse()
        .slice(-30)
        .map((r) => ({ id: r.id, v: r.inputTokens + r.outputTokens, status: r.status })),
    [runs],
  )

  if (series.length === 0) {
    return (
      <div className="text-muted-foreground flex h-[104px] items-center justify-center text-xs">
        No runs yet
      </div>
    )
  }

  const peak = Math.max(0, ...series.map((s) => s.v))
  const scale = Math.max(1, peak) // avoid /0 when every run is 0-token
  const active = hover !== null ? series[hover] : null

  return (
    <div className="relative">
      {/* Hover readout — peak by default, the hovered run's value on hover. */}
      <div className="mb-1 flex h-4 items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{series.length} runs</span>
        {active ? (
          <span className="font-mono">
            <span className="text-foreground font-medium">{fmtNum(active.v)}</span>
            <span className="text-muted-foreground"> tok · {active.status.toLowerCase()}</span>
          </span>
        ) : (
          <span className="text-muted-foreground font-mono">peak {fmtNum(peak)} tok</span>
        )}
      </div>

      {/* Bars — width-capped so a few runs don't balloon and 30 don't overflow. */}
      <div className="border-border/60 relative flex h-20 items-end justify-start gap-[3px] border-b">
        {/* Recessive y-gridlines: peak (top) and half-peak (mid). */}
        <div
          aria-hidden
          className="border-foreground/10 pointer-events-none absolute inset-x-0 top-0 border-t border-dashed"
        />
        <div
          aria-hidden
          className="border-foreground/10 pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed"
        />
        {series.map((s, i) => {
          const color =
            s.status === 'FAILED' || s.status === 'TIMEOUT'
              ? 'bg-red-500/70'
              : s.status === 'RUNNING' || s.status === 'QUEUED'
                ? 'bg-blue-500/70'
                : s.v === 0
                  ? 'bg-muted-foreground/25'
                  : 'bg-primary/60'
          return (
            <div
              key={s.id}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover((h) => (h === i ? null : h))}
              title={`${fmtNum(s.v)} tokens · ${s.status.toLowerCase()}`}
              className={cn(
                'min-w-[3px] max-w-[14px] flex-1 rounded-t-[3px] transition-opacity',
                color,
                s.status === 'RUNNING' && 'animate-pulse',
                hover !== null && hover !== i && 'opacity-40',
              )}
              style={{ height: `${Math.max(4, (s.v / scale) * 100)}%` }}
            />
          )
        })}
      </div>
    </div>
  )
}

/* Runs-by-status breakdown — stacked bar + legend, all real (from listRuns). */
const RUN_STATUS_META: { key: RunStatus; label: string; color: string }[] = [
  { key: 'SUCCEEDED', label: 'Succeeded', color: 'bg-emerald-500' },
  { key: 'RUNNING', label: 'Running', color: 'bg-blue-500' },
  { key: 'QUEUED', label: 'Queued', color: 'bg-zinc-400' },
  { key: 'FAILED', label: 'Failed', color: 'bg-red-500' },
  { key: 'TIMEOUT', label: 'Timeout', color: 'bg-amber-500' },
  { key: 'CANCELLED', label: 'Cancelled', color: 'bg-zinc-500' },
]

function RunStatusBreakdown({ runs }: { runs: Run[] }) {
  const counts = useMemo(() => {
    const m = {} as Record<RunStatus, number>
    for (const r of runs) m[r.status] = (m[r.status] ?? 0) + 1
    return m
  }, [runs])

  const total = runs.length
  if (total === 0) {
    return (
      <div className="text-muted-foreground flex h-full min-h-[104px] items-center justify-center text-xs">
        No runs yet
      </div>
    )
  }

  const present = RUN_STATUS_META.filter((s) => (counts[s.key] ?? 0) > 0)
  const finished = (['SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED'] as RunStatus[]).reduce(
    (a, k) => a + (counts[k] ?? 0),
    0,
  )
  const rate = finished ? Math.round(((counts.SUCCEEDED ?? 0) / finished) * 100) : null

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Stacked proportion bar (2px surface gaps between segments). */}
      <div className="bg-muted flex h-3 gap-[2px] overflow-hidden rounded-full">
        {present.map((s) => (
          <div
            key={s.key}
            className={cn('h-full', s.color)}
            style={{ width: `${((counts[s.key] ?? 0) / total) * 100}%` }}
            title={`${s.label}: ${counts[s.key]}`}
          />
        ))}
      </div>

      {/* Legend with counts — dimmed when a status has none. */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
        {RUN_STATUS_META.map((s) => {
          const c = counts[s.key] ?? 0
          return (
            <div key={s.key} className={cn('flex items-center gap-1.5 text-xs', c === 0 && 'opacity-40')}>
              <span className={cn('size-2 shrink-0 rounded-full', s.color)} />
              <span className="text-muted-foreground flex-1 truncate">{s.label}</span>
              <span className="font-mono font-medium tabular-nums">{c}</span>
            </div>
          )
        })}
      </div>

      <div className="text-muted-foreground mt-auto flex justify-between border-t pt-2 text-[11px]">
        <span>{total} runs</span>
        <span className="font-mono">{rate === null ? '—' : `${rate}% success`}</span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

function CockpitPageInner() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  // Selection is driven globally by the top-bar WorkspaceSwitcher (shared hook).
  const [workspaceId] = useWorkspaceSelection(workspaces)

  const [agents, setAgents] = useState<Agent[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [executions, setExecutions] = useState<WorkflowExecution[]>([])
  const [activeExec, setActiveExec] = useState<WorkflowExecution | null>(null)
  const [servers, setServers] = useState<MCPServer[]>([])
  const [cost, setCost] = useState<CostSummary | null>(null)

  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [updatedAt, setUpdatedAt] = useState<number>(() => 0)
  // A ticking "now" so "updated Xs ago" re-renders each second — kept in state
  // (seeded once, updated in the interval) rather than reading Date.now() during render.
  const [now, setNow] = useState<number>(() => Date.now())
  const firstLoad = useRef(true)

  /* Load workspaces once — selection is resolved by useWorkspaceSelection. */
  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => {
        const usable = workspaces.filter((w) => w.status !== 'DELETED')
        setWorkspaces(usable)
        if (usable.length === 0) setReady(true)
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load workspaces'))
  }, [])

  // Latest selected workspace — set in the poll effect below. `load` closes over
  // a fixed workspaceId, so a response that lands after the user switched
  // workspaces is dropped instead of writing the old workspace's data.
  const latestWsRef = useRef(workspaceId)

  const load = useCallback(async () => {
    if (!workspaceId) return
    try {
      const [agentsRes, runsRes, execRes, serverRes, costRes] = await Promise.all([
        platformApi.listAgents(workspaceId),
        platformApi.listRuns({ workspaceId, limit: 50 }),
        phase2Api.listExecutions({ workspaceId, limit: 20 }),
        phase2Api.listMcpServers(workspaceId),
        platformApi.costSummary({ groupBy: 'agent' }).catch(() => null),
      ])
      if (latestWsRef.current !== workspaceId) return // stale: workspace switched
      setAgents(agentsRes.agents)
      setRuns(runsRes.runs)
      setExecutions(execRes.executions)
      setServers(serverRes.servers)
      if (costRes) setCost(costRes)

      // Detail (with steps) for the most relevant execution: newest running, else newest.
      const focus =
        execRes.executions.find((e) => e.status === 'RUNNING') ?? execRes.executions[0]
      if (focus) {
        const { execution } = await phase2Api.getExecution(focus.id)
        setActiveExec(execution)
      } else {
        setActiveExec(null)
      }

      setError(null)
      setUpdatedAt(Date.now())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to refresh cockpit')
    } finally {
      if (firstLoad.current) {
        firstLoad.current = false
        setReady(true)
      }
    }
  }, [workspaceId])

  /* Reset to the loading state the moment the workspace changes (during render,
   * not in an effect). */
  const [loadedWs, setLoadedWs] = useState(workspaceId)
  if (loadedWs !== workspaceId) {
    setLoadedWs(workspaceId)
    setReady(false)
  }

  /* Initial load + poll every 5s while the tab is visible. The initial fetch is
   * inlined in an async IIFE so its setState lands after await; the interval
   * reuses `load` (a call inside a timer callback isn't a synchronous effect
   * setState). */
  useEffect(() => {
    if (!workspaceId) return
    let active = true
    firstLoad.current = true
    latestWsRef.current = workspaceId
    ;(async () => {
      if (active) await load()
    })()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, 5000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [workspaceId, load])

  /* Re-render "updated Xs ago" every second (Date.now() read in the callback,
   * never during render). */
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  /* ---- Real aggregations ---- */
  const stats = useMemo(() => {
    const by = (s: RunStatus) => runs.filter((r) => r.status === s).length
    const tokens = runs.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0)
    const costUsd = runs.reduce((a, r) => a + r.costUsd, 0)
    const durations = runs
      .map((r) => durationOf(r.startedAt, r.finishedAt))
      .filter((d): d is number => d !== null && d >= 0)
    const avgLatency = durations.length
      ? durations.reduce((a, d) => a + d, 0) / durations.length
      : null
    const runningExec = executions.filter((e) => e.status === 'RUNNING').length
    const completed = by('SUCCEEDED')
    const failed = by('FAILED') + by('TIMEOUT')
    const terminal = completed + failed + by('CANCELLED')
    return {
      activeAgents: agents.length,
      running: by('RUNNING') + runningExec,
      queued: by('QUEUED'),
      completed,
      failed,
      tokens,
      costUsd,
      avgLatency,
      successRate: terminal ? Math.round((completed / terminal) * 100) : null,
    }
  }, [runs, executions, agents])

  const secondsAgo = updatedAt ? Math.floor((now - updatedAt) / 1000) : null

  /* Header status pill — driven by real fetch state, not hardcoded. */
  const stale = secondsAgo !== null && secondsAgo > 30
  const liveStatus = error
    ? { active: false, label: 'OFFLINE', className: 'bg-red-500/10 text-red-600 dark:text-red-400' }
    : stale
      ? { active: false, label: 'DEGRADED', className: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' }
      : { active: true, label: 'LIVE', className: 'bg-blue-500/10 text-blue-600 dark:text-blue-400' }

  /* ---- Loading ---- */
  if (!ready) {
    return (
      <div className="space-y-4 p-1">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-5 w-full max-w-md" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Skeleton className="h-80 rounded-2xl lg:col-span-2" />
          <Skeleton className="h-80 rounded-2xl" />
        </div>
      </div>
    )
  }

  const noWorkspace = workspaces && workspaces.length === 0

  return (
    <div className="cockpit-root relative space-y-5">
      <style>{`
        .cockpit-root::before{
          content:"";position:fixed;inset:0;pointer-events:none;z-index:-1;
          background-image:radial-gradient(circle at 1px 1px, color-mix(in oklab, var(--color-foreground) 8%, transparent) 1px, transparent 0);
          background-size:26px 26px;mask-image:radial-gradient(ellipse 80% 60% at 50% 0%, black, transparent 75%);
        }
        @keyframes flow-dash{to{stroke-dashoffset:-12}}
        .flow-line{stroke-dasharray:4 4;animation:flow-dash .7s linear infinite}
      `}</style>

      {/* Command bar */}
      <header className="flex flex-wrap items-center justify-between gap-3" data-reveal>
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 text-white shadow-lg shadow-blue-500/30">
            <GaugeIcon className="size-5" weight="fill" />
          </div>
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
              Cockpit
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
                  liveStatus.className,
                )}
              >
                <LiveDot active={liveStatus.active} />
                {liveStatus.label}
              </span>
            </h1>
            <p className="text-muted-foreground text-sm">
              Mission control — real-time operations across your workspace
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground hidden items-center gap-1.5 text-xs sm:flex">
            <BroadcastIcon className="size-3.5" />
            {secondsAgo === null ? 'syncing…' : `updated ${secondsAgo}s ago`}
          </span>
          <Button variant="outline" size="icon" aria-label="Refresh" onClick={() => void load()}>
            <ArrowsClockwiseIcon />
          </Button>
        </div>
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
          className="bg-card/60 ring-foreground/10 flex min-h-72 flex-col items-center justify-center gap-2 rounded-2xl text-center ring-1"
          data-reveal
        >
          <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
            <GaugeIcon className="size-6" />
          </div>
          <h2 className="mt-2 text-lg font-semibold">No workspace to monitor</h2>
          <p className="text-muted-foreground max-w-sm text-sm">
            Create a workspace and run an agent — the cockpit lights up with live telemetry.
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
          {/* Mission Overview — hero KPIs */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-reveal>
            <HeroTile
              icon={CircleNotchIcon}
              label="Running"
              value={fmtNum(stats.running)}
              valueClassName={stats.running > 0 ? 'text-blue-600 dark:text-blue-400' : undefined}
              spin={stats.running > 0}
              live={stats.running > 0}
            />
            <HeroTile
              icon={XCircleIcon}
              label="Failed"
              value={fmtNum(stats.failed)}
              valueClassName={stats.failed > 0 ? 'text-red-500' : undefined}
            />
            <HeroTile icon={CoinsIcon} label="Est. cost" value={fmtCost(stats.costUsd)} />
            <HeroTile
              icon={CheckCircleIcon}
              label="Success rate"
              value={stats.successRate === null ? '—' : `${stats.successRate}%`}
            />
          </div>

          {/* Secondary telemetry strip */}
          <div
            className="text-muted-foreground flex flex-wrap items-center gap-x-6 gap-y-1.5 px-1 text-sm"
            data-reveal
          >
            <InlineStat icon={RobotIcon} label="Agents" value={fmtNum(stats.activeAgents)} />
            <InlineStat icon={StackIcon} label="Queued" value={fmtNum(stats.queued)} />
            <InlineStat icon={LightningIcon} label="Tokens" value={fmtNum(stats.tokens)} />
            <InlineStat
              icon={ClockIcon}
              label="Avg latency"
              value={stats.avgLatency === null ? '—' : fmtDuration(stats.avgLatency)}
            />
          </div>

          {/* Workflow monitor — falls back to live run activity when no executions exist yet */}
          {executions.length === 0 ? (
            <Panel
              title="Live run activity"
              icon={LightningIcon}
              right={
                <Link
                  href="/dashboard/workflows"
                  className="text-muted-foreground hover:text-foreground text-xs transition-colors"
                >
                  Workflows →
                </Link>
              }
            >
              <TokenBars runs={runs} />
              <p className="text-muted-foreground mt-3 text-xs">
                No workflow executions yet — runs appear live here.
              </p>
            </Panel>
          ) : (
            <Panel
              title="Workflow monitor"
              icon={FlowArrowIcon}
              right={
                activeExec ? (
                  <span className="text-muted-foreground truncate text-xs">
                    {activeExec.workflowName ?? 'workflow'} · {timeAgo(activeExec.createdAt)} ago
                  </span>
                ) : null
              }
            >
              <WorkflowGraph exec={activeExec} />
            </Panel>
          )}

          {/* Row: Runs by status + Cost + Throughput (unless promoted to the hero slot) + MCP */}
          <div
            className={cn(
              'grid grid-cols-1 gap-4 sm:grid-cols-2',
              executions.length === 0 ? 'xl:grid-cols-3' : 'xl:grid-cols-4',
            )}
          >
            <Panel title="Runs by status" icon={ListChecksIcon}>
              <RunStatusBreakdown runs={runs} />
            </Panel>

            <Panel title="Cost by agent" icon={CoinsIcon}>
              <CostBars cost={cost} />
            </Panel>

            {executions.length > 0 && (
              <Panel
                title="Tokens / run"
                icon={LightningIcon}
                right={<span className="text-muted-foreground text-xs">last {Math.min(runs.length, 30)}</span>}
              >
                <TokenBars runs={runs} />
                <div className="text-muted-foreground mt-auto flex justify-between pt-3 text-[11px]">
                  <span>{fmtNum(stats.tokens)} tokens total</span>
                  <span>{stats.successRate === null ? '—' : `${stats.successRate}% success`}</span>
                </div>
              </Panel>
            )}

            <Panel
              title="Tool connections"
              icon={PlugsConnectedIcon}
              right={
                <span className="text-muted-foreground text-xs">
                  {/* Display-level "connected" mirrors the Integrations page: OAuth
                      servers need a live connection; local servers count once enabled. */}
                  {servers.filter(
                    (s) =>
                      s.connection.status === 'CONNECTED' ||
                      (s.enabled && s.connection.status === 'LOCAL'),
                  ).length}
                  /{servers.length}
                </span>
              }
            >
              <div className="flex h-full flex-col gap-2">
                {servers.length === 0 ? (
                  <p className="text-muted-foreground m-auto text-center text-xs">No tool servers connected</p>
                ) : (
                  servers.map((s) => <McpMini key={s.id} server={s} />)
                )}
              </div>
            </Panel>
          </div>
        </>
      )}
    </div>
  )
}

export default function CockpitPage() {
  return (
    <Suspense>
      <CockpitPageInner />
    </Suspense>
  )
}

/* ------------------------------------------------------------------ */
/* Sub-components                                                       */
/* ------------------------------------------------------------------ */

/* Hero KPI tile — the four headline figures, deliberately heavier than the strip below. */
function HeroTile({
  icon: Icon,
  label,
  value,
  valueClassName,
  spin,
  live,
}: {
  icon: React.ComponentType<{ className?: string; weight?: 'fill' | 'bold' }>
  label: string
  value: string
  valueClassName?: string
  spin?: boolean
  live?: boolean
}) {
  return (
    <div className="bg-card/60 ring-foreground/10 overflow-hidden rounded-2xl p-4 ring-1 backdrop-blur-sm transition-shadow hover:shadow-md">
      <div className="flex items-center justify-between gap-2">
        <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
          <Icon className={cn('size-3.5 shrink-0', spin && 'animate-spin')} weight="bold" />
          <span className="truncate">{label}</span>
        </div>
        {live !== undefined && <LiveDot active={live} className="shrink-0" />}
      </div>
      <div
        className={cn(
          'mt-3 truncate font-mono text-3xl font-semibold tabular-nums',
          valueClassName ?? 'text-foreground',
        )}
      >
        {value}
      </div>
    </div>
  )
}

/* Secondary inline stat — muted label: value pair for the compact strip. */
function InlineStat({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string; weight?: 'fill' | 'bold' }>
  label: string
  value: string
}) {
  return (
    <span className="flex items-center gap-1.5">
      <Icon className="size-3.5 shrink-0" weight="bold" />
      <span>{label}:</span>
      <span className="text-foreground font-mono font-medium tabular-nums">{value}</span>
    </span>
  )
}

/* Workflow graph — Trigger → step agents → Output, real per-node status. */
function WorkflowGraph({ exec }: { exec: WorkflowExecution | null }) {
  if (!exec) {
    return (
      <div className="text-muted-foreground flex h-40 flex-col items-center justify-center gap-2 text-center text-xs">
        <FlowArrowIcon className="size-6 opacity-40" />
        No workflow executions yet in this workspace.
      </div>
    )
  }
  const steps = [...(exec.steps ?? [])].sort((a, b) => a.stepOrder - b.stepOrder)
  const nodes: Array<{ key: string; label: string; sub: string; status: RunStatus | 'DONE' | 'IDLE' }> = [
    { key: 'trigger', label: 'Trigger', sub: 'input', status: 'DONE' },
    ...steps.map((s) => ({
      key: s.runId,
      label: ROLE_LABEL[s.agentType] ?? s.agentType,
      sub: s.agentName,
      status: s.status,
    })),
    {
      key: 'output',
      label: 'Output',
      sub: exec.status.toLowerCase(),
      status:
        exec.status === 'SUCCEEDED'
          ? 'DONE'
          : exec.status === 'FAILED'
            ? 'FAILED'
            : exec.status === 'RUNNING'
              ? 'IDLE'
              : 'IDLE',
    },
  ]

  const nodeColor = (s: RunStatus | 'DONE' | 'IDLE') => {
    if (s === 'DONE' || s === 'SUCCEEDED') return 'ring-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
    if (s === 'RUNNING') return 'ring-blue-500/50 bg-blue-500/10 text-blue-600 dark:text-blue-400'
    if (s === 'FAILED' || s === 'TIMEOUT') return 'ring-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
    if (s === 'QUEUED') return 'ring-foreground/15 bg-muted text-muted-foreground'
    return 'ring-foreground/10 bg-muted/50 text-muted-foreground'
  }

  return (
    <div className="flex items-stretch gap-1 overflow-x-auto pb-1">
      {nodes.map((n, i) => (
        <div key={n.key} className="flex shrink-0 items-center">
          <div
            className={cn(
              'flex w-32 flex-col gap-1 rounded-xl px-3 py-2.5 ring-1 transition-all',
              nodeColor(n.status),
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {n.status === 'RUNNING' ? (
                <CircleNotchIcon className="size-3.5 shrink-0 animate-spin" />
              ) : (
                <span
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    n.status === 'DONE' || n.status === 'SUCCEEDED'
                      ? 'bg-emerald-500'
                      : n.status === 'FAILED' || n.status === 'TIMEOUT'
                        ? 'bg-red-500'
                        : 'bg-zinc-400',
                  )}
                />
              )}
              <span className="truncate text-sm font-medium">{n.label}</span>
            </div>
            <span className="text-muted-foreground truncate text-[11px]">{n.sub}</span>
          </div>
          {i < nodes.length - 1 && (
            <svg width="26" height="10" viewBox="0 0 26 10" className="shrink-0" aria-hidden>
              <line
                x1="0"
                y1="5"
                x2="26"
                y2="5"
                stroke="currentColor"
                strokeWidth="1.5"
                className={cn(
                  'text-foreground/25',
                  n.status === 'RUNNING' && 'flow-line text-blue-500',
                )}
              />
            </svg>
          )}
        </div>
      ))}
    </div>
  )
}

function CostBars({ cost }: { cost: CostSummary | null }) {
  if (!cost || cost.breakdown.length === 0) {
    return (
      <div className="text-muted-foreground flex h-full min-h-[104px] items-center justify-center text-xs">
        No cost data yet
      </div>
    )
  }
  const rows = [...cost.breakdown].sort((a, b) => b.costUsd - a.costUsd).slice(0, 6)
  const max = Math.max(...rows.map((r) => r.costUsd), cost.totals.costUsd > 0 ? 0.0000001 : 1)
  return (
    <div className="flex h-full flex-col gap-2.5">
      {rows.map((r) => (
        <div key={r.key}>
          <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate font-medium">{r.label}</span>
            <span className="text-muted-foreground shrink-0 font-mono">
              {fmtCost(r.costUsd)} · {fmtNum(r.inputTokens + r.outputTokens)} tok
            </span>
          </div>
          <div className="bg-muted h-2 overflow-hidden rounded-full">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-sky-400 transition-all"
              style={{ width: `${Math.max(3, (r.costUsd / max) * 100)}%` }}
            />
          </div>
        </div>
      ))}
      <div className="text-muted-foreground mt-auto flex justify-between border-t pt-2 text-[11px]">
        <span>{cost.totals.calls} calls</span>
        <span className="font-mono">{fmtCost(cost.totals.costUsd)} total</span>
      </div>
    </div>
  )
}

function McpMini({ server }: { server: MCPServer }) {
  const s = server.connection.status
  const style =
    s === 'CONNECTED'
      ? { dot: 'bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400' }
      : s === 'PENDING_AUTH'
        ? { dot: 'bg-amber-500', text: 'text-amber-600 dark:text-amber-400' }
        : s === 'LOCAL'
          ? { dot: 'bg-sky-500', text: 'text-sky-600 dark:text-sky-400' }
          : s === 'ERROR'
            ? { dot: 'bg-red-500', text: 'text-red-600 dark:text-red-400' }
            : { dot: 'bg-zinc-400', text: 'text-muted-foreground' }
  return (
    <div className="bg-background/40 ring-foreground/10 flex items-center gap-2.5 rounded-xl p-2.5 ring-1">
      <span className={cn('size-2 shrink-0 rounded-full', style.dot, s === 'PENDING_AUTH' && 'animate-pulse')} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              'truncate text-sm font-medium',
              server.name !== 'activepieces' && 'font-mono',
            )}
          >
            {server.name === 'activepieces' ? 'Automation engine' : server.name}
          </span>
          {!server.enabled && (
            <Badge className="bg-muted text-muted-foreground border-0 px-1.5 py-0 text-[10px]">off</Badge>
          )}
        </div>
        <div className="text-muted-foreground truncate text-[11px]">
          {server.allowedTools.length} tools · {MCP_TYPE_LABEL[server.type] ?? server.type}
        </div>
      </div>
      <span className={cn('shrink-0 text-[11px] font-medium', style.text)}>
        {s.replaceAll('_', ' ').toLowerCase()}
      </span>
    </div>
  )
}
