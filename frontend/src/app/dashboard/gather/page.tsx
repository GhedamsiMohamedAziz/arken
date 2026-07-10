'use client'

import Link from 'next/link'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BroadcastIcon,
  CpuIcon,
  CubeIcon,
  FileTextIcon,
  FunnelIcon,
  LightningIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  PlugsConnectedIcon,
  PlusIcon,
  RobotIcon,
  ShareNetworkIcon,
  TerminalWindowIcon,
  WarningCircleIcon,
  WarningIcon,
} from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import {
  platformApi,
  phase2Api,
  automationsApi,
  gatherApi,
  streamRunEvents,
  type Run,
  type RunStatus,
  type Agent,
  type GatherClass,
  type MCPServer,
  type TriggerHook,
  type TriggerSchedule,
  type TenantTriggerRun,
  type Workspace,
} from '@/lib/platform-api'
import {
  type GEvent,
  type GKlass,
  type GSource,
  type GSourceKind,
  type GSourceStatus,
  fmtBytes,
  timeAgo,
  latestOf,
  withRel,
  mapRunEvent,
  mapTriggerRun,
  matchesSource,
} from '@/lib/gather-events'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { cn } from '@/lib/utils'

/** Colour a semantic-class chip by its peak priority (D1). */
function routeTone(p: number): string {
  if (p >= 75) return 'border-red-500/30 text-red-600 dark:text-red-400 bg-red-500/10'
  if (p >= 45) return 'border-primary/30 text-primary bg-primary/10'
  return 'border-border text-muted-foreground bg-muted/40'
}

/* Domain model + pure mapping/formatting logic live in @/lib/gather-events
 * (extracted so the RunEvent/TriggerRun → GEvent layer is unit-tested). */

const MAX_BUFFER = 300
const DISPLAY = 120
const POLL_MS = 3000
const BACKFILL_RUNS = 6
const RATE_WINDOW_MS = 60_000

/* ------------------------------------------------------------------ */
/* Class palette (rail + chip). Text stays on ink tokens.             */
/* ------------------------------------------------------------------ */

const KLASS: Record<GKlass, { rail: string; chip: string; glow: string }> = {
  critical: { rail: 'bg-red-500', chip: 'bg-red-500/10 text-red-600 dark:text-red-400', glow: 'shadow-[0_0_10px] shadow-red-500/50' },
  alert: { rail: 'bg-orange-500', chip: 'bg-orange-500/10 text-orange-600 dark:text-orange-400', glow: 'shadow-[0_0_10px] shadow-orange-500/50' },
  transactional: { rail: 'bg-blue-500', chip: 'bg-blue-500/10 text-blue-600 dark:text-blue-400', glow: '' },
  analytical: { rail: 'bg-violet-500', chip: 'bg-violet-500/10 text-violet-600 dark:text-violet-400', glow: '' },
  informational: { rail: 'bg-cyan-500', chip: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400', glow: '' },
  system: { rail: 'bg-zinc-400', chip: 'bg-zinc-500/10 text-zinc-500', glow: '' },
}

const GLYPH_ICON = {
  run: RobotIcon,
  tool: TerminalWindowIcon,
  llm: CpuIcon,
  file: FileTextIcon,
  progress: BroadcastIcon,
  switch: ShareNetworkIcon,
  trigger: LightningIcon,
} as const

/* ------------------------------------------------------------------ */
/* OpenCode Office — the real opencode-visualiser                        */
/* (github.com/psinetron/opencode-visualiser, MIT) wired to live data.   */
/* Its actual pixel-art sprite frames live in /public/opencode-office;   */
/* each run is a character and its run status picks the animation, just  */
/* like the plugin (busy→work, idle→idle, done→coffee, failed→error),    */
/* cycled at the original's 6fps. Sprites/LICENSE copied verbatim.       */
/* ------------------------------------------------------------------ */

type WorkerState = 'work' | 'idle' | 'done' | 'fail'

const ROLE_LABEL: Record<string, string> = {
  PLANNER: 'Planner',
  DEVELOPER: 'Developer',
  QA: 'QA',
  REVIEWER: 'Reviewer',
  MARKETING: 'Marketing',
  CUSTOM: 'Agent',
}

// Host half of the bridge palette contract: AgentType → sprite palette index.
const AGENT_PALETTE: Record<string, number> = {
  PLANNER: 0,
  DEVELOPER: 1,
  QA: 2,
  REVIEWER: 3,
  MARKETING: 4,
  CUSTOM: 5,
}

/** Small deterministic hash of the agent id → 0–359 hue shift (kept under 60
 *  so same-palette agents differ subtly rather than wildly). */
function hueShiftOf(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return Math.abs(h) % 60
}

/* Structural equality guards for the 3s poll: return true when nothing the UI
 * derives from has changed, so the poll can keep the PREVIOUS array reference
 * and downstream memos (the office model) don't invalidate — and the iframe
 * isn't re-synced (done-chime, bubbles) — every cycle. */
function sameRuns(a: Run[], b: Run[]): boolean {
  if (a.length !== b.length) return false
  return a.every((r, i) => {
    const o = b[i]
    return r.id === o.id && r.agentId === o.agentId && r.status === o.status && r.createdAt === o.createdAt
  })
}
function sameAgents(a: Agent[], b: Agent[]): boolean {
  if (a.length !== b.length) return false
  return a.every((x, i) => {
    const o = b[i]
    return x.id === o.id && x.name === o.name && x.type === o.type
  })
}

function workerState(status: RunStatus): WorkerState {
  switch (status) {
    case 'RUNNING':
      return 'work'
    case 'SUCCEEDED':
      return 'done'
    case 'FAILED':
    case 'TIMEOUT':
      return 'fail'
    default:
      return 'idle' // QUEUED, CANCELLED
  }
}

/* Connection state for the intake header chip. Poll liveness drives it:
 * both core surfaces up = live, either down = degraded, both down = offline. */
type Conn = 'connecting' | 'live' | 'degraded' | 'offline'

/* ================================================================== */
/* Page                                                                */
/* ================================================================== */

function GatherPageInner() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)

  const [events, setEvents] = useState<GEvent[]>([])
  // GATHER semantic routing (D1): id → {category, priority} for the buffer.
  const [routeMap, setRouteMap] = useState<Record<string, { category: GatherClass; priority: number }>>({})
  const [runs, setRuns] = useState<Run[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [servers, setServers] = useState<MCPServer[]>([])
  const [hooks, setHooks] = useState<TriggerHook[]>([])
  const [schedules, setSchedules] = useState<TriggerSchedule[]>([])
  const [triggerRuns, setTriggerRuns] = useState<TenantTriggerRun[]>([])

  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conn, setConn] = useState<Conn>('connecting')
  const [paused, setPaused] = useState(false)
  const [newCount, setNewCount] = useState(0)
  // Ticking "now" (seeded once, advanced by the 1s interval) so "Xs ago" and
  // per-minute rates stay fresh without reading Date.now() during render.
  const [now, setNow] = useState<number>(() => Date.now())

  // Filters
  const [fSource, setFSource] = useState('all')
  const [fKlass, setFKlass] = useState('all')
  const [fUrgency, setFUrgency] = useState('all')
  const [query, setQuery] = useState('')
  const [srcSel, setSrcSel] = useState<{ kind: GSourceKind; id: string; name: string } | null>(null)

  // Pause freezes the event SET (a snapshot of the buffer), not the derived
  // view — so filters/search still work on the frozen data while paused.
  const [frozenEvents, setFrozenEvents] = useState<GEvent[] | null>(null)

  // Live plumbing (refs so effects don't re-subscribe on every render)
  const subs = useRef<Map<string, () => void>>(new Map())
  const seen = useRef<Set<string>>(new Set())
  const runName = useRef<Map<string, string>>(new Map())
  const pausedRef = useRef(false)
  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  /* Push a real event into the bounded ring buffer (dedupe by id). */
  const pushEvents = useCallback((incoming: GEvent[]) => {
    const fresh = incoming.filter((e) => !seen.current.has(e.id))
    if (fresh.length === 0) return
    fresh.forEach((e) => seen.current.add(e.id))
    if (pausedRef.current) setNewCount((n) => n + fresh.length)
    setEvents((prev) => {
      const merged = [...fresh, ...prev]
      if (merged.length > MAX_BUFFER) {
        const kept = merged.slice(0, MAX_BUFFER)
        // Drop evicted ids from `seen` so a genuinely new event can reuse the
        // slot — BUT keep trigger ids (`trg:`), which the poll re-fetches every
        // cycle and would otherwise re-count as "new" once evicted.
        merged.slice(MAX_BUFFER).forEach((d) => {
          if (!d.id.startsWith('trg:')) seen.current.delete(d.id)
        })
        return kept
      }
      return merged
    })
  }, [])

  /* Tear down one run's SSE stream (aborts the fetch → backend closes too). */
  const unsubscribeRun = useCallback((runId: string) => {
    const u = subs.current.get(runId)
    if (u) u()
    subs.current.delete(runId)
  }, [])

  /* Subscribe to one active run's SSE event stream. Idempotent. */
  const subscribeRun = useCallback(
    (runId: string, agentName: string) => {
      if (subs.current.has(runId)) return
      const unsub = streamRunEvents(runId, (msg) => {
        if (msg.kind === 'event') {
          const g = mapRunEvent(runId, agentName, msg.event)
          if (g) pushEvents([g])
          // RUN_COMPLETED / RUN_FAILED are terminal, but the backend keeps a
          // live-subscribed socket open with heartbeats and never sends `end`.
          // Tear down here or the connection (client + server) leaks forever.
          if (msg.event.type === 'RUN_COMPLETED' || msg.event.type === 'RUN_FAILED') {
            unsubscribeRun(runId)
          }
        } else if (msg.kind === 'end') {
          unsubscribeRun(runId)
        }
      })
      subs.current.set(runId, unsub)
    },
    [pushEvents, unsubscribeRun],
  )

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

  /* Fresh workspace → wipe the buffer and UI state before polling. Done during
   * render (keyed on workspaceId) so there's no setState-in-effect. */
  const [loadedWs, setLoadedWs] = useState(workspaceId)
  if (loadedWs !== workspaceId) {
    setLoadedWs(workspaceId)
    setReady(false)
    setConn('connecting')
    setError(null)
    setEvents([])
    setNewCount(0)
    setPaused(false)
    setFrozenEvents(null)
    setSrcSel(null)
    setRouteMap({}) // drop the previous workspace's semantic-routing chips
  }

  /* Poll the real intake surface + manage SSE subscriptions per workspace. */
  useEffect(() => {
    if (!workspaceId) return
    let cancelled = false
    const localSubs = subs.current

    // Clear the dedupe/run-name caches for the new workspace before polling.
    seen.current.clear()
    runName.current.clear()

    const poll = async (first: boolean) => {
      try {
        // allSettled, not all: one flaky endpoint must degrade its own zone,
        // not blank the whole page. Each surface is read independently below.
        const settled = await Promise.allSettled([
          platformApi.listRuns({ workspaceId, limit: 25 }),
          phase2Api.listMcpServers(workspaceId),
          automationsApi.listHooks(workspaceId),
          automationsApi.listSchedules(workspaceId),
          automationsApi.listTriggerRuns(workspaceId, 20),
          platformApi.listAgents(workspaceId),
        ])
        if (cancelled) return

        const [runsR, srvR, hookR, schedR, trigR, agentR] = settled
        const runsRes = runsR.status === 'fulfilled' ? runsR.value : null
        const srvRes = srvR.status === 'fulfilled' ? srvR.value : null
        const hookRes = hookR.status === 'fulfilled' ? hookR.value : { hooks: [] }
        const schedRes = schedR.status === 'fulfilled' ? schedR.value : { schedules: [] }
        const trigRes = trigR.status === 'fulfilled' ? trigR.value : { triggerRuns: [] }
        const agentRes = agentR.status === 'fulfilled' ? agentR.value : null

        // Patch only the surfaces that succeeded; a failed one keeps its last
        // known value instead of blanking (the header chip flags the degrade).
        if (runsRes) {
          runsRes.runs.forEach((r) => runName.current.set(r.id, r.agentName ?? 'agent'))
          setRuns((prev) => (sameRuns(prev, runsRes.runs) ? prev : runsRes.runs))
        }
        if (srvRes) setServers(srvRes.servers)
        if (agentRes) setAgents((prev) => (sameAgents(prev, agentRes.agents) ? prev : agentRes.agents))
        setHooks(hookRes.hooks)
        setSchedules(schedRes.schedules)
        setTriggerRuns(trigRes.triggerRuns)

        // External intake events: newly-seen trigger runs.
        pushEvents(trigRes.triggerRuns.map(mapTriggerRun))

        // Subscribe / reconcile only when we actually have a fresh runs list —
        // otherwise leave existing subscriptions alone rather than tearing them
        // all down because one poll for the runs list happened to fail.
        if (runsRes) {
          const active = runsRes.runs.filter((r) => r.status === 'RUNNING' || r.status === 'QUEUED')
          active.forEach((r) => subscribeRun(r.id, r.agentName ?? 'agent'))
          const activeIds = new Set(active.map((r) => r.id))
          subs.current.forEach((_u, id) => {
            if (!activeIds.has(id)) unsubscribeRun(id)
          })

          // First load: backfill historical events from the most recent runs so
          // the stream has real content even when nothing is active right now.
          if (first) {
            const recent = runsRes.runs.slice(0, BACKFILL_RUNS)
            const batches = await Promise.all(
              recent.map((r) =>
                phase2Api
                  .listRunEvents(r.id, { limit: 40 })
                  .then((res) => res.events.map((ev) => mapRunEvent(r.id, r.agentName ?? 'agent', ev)))
                  .catch(() => [] as (GEvent | null)[]),
              ),
            )
            if (!cancelled) pushEvents(batches.flat().filter((g): g is GEvent => g !== null))
          }
        }

        if (cancelled) return

        // Connection state: runs + MCP servers are the core surfaces. Both down
        // = offline (banner); either down = degraded (chip only, feed partial);
        // all good = live. Makes a half-alive feed visible instead of silent.
        if (!runsRes && !srvRes) {
          const why = runsR.status === 'rejected' ? runsR.reason : srvR.status === 'rejected' ? srvR.reason : null
          setConn('offline')
          setError(why instanceof Error ? why.message : 'Failed to reach the intake stream')
        } else {
          setConn(settled.some((r) => r.status === 'rejected') ? 'degraded' : 'live')
          setError(null)
        }
      } catch (e) {
        if (!cancelled) {
          setConn('offline')
          setError(e instanceof Error ? e.message : 'Failed to reach the intake stream')
        }
      } finally {
        if (!cancelled && first) setReady(true)
      }
    }

    void poll(true)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void poll(false)
    }, POLL_MS)

    return () => {
      cancelled = true
      clearInterval(timer)
      localSubs.forEach((u) => u())
      localSubs.clear()
    }
  }, [workspaceId, pushEvents, subscribeRun, unsubscribeRun])

  /* Tick every second so "Xs ago" and per-minute rates stay fresh. */
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  /* GATHER semantic routing (D1): batch-classify the visible buffer (debounced)
   * so the Office can group events by meaning, not just activity. */
  useEffect(() => {
    if (events.length === 0) return
    let cancelled = false
    const timer = setTimeout(() => {
      const batch = events
        .slice(0, 100)
        .map((e) => ({ id: e.id, text: `${e.type} ${e.preview ?? ''}`, source: e.sourceName }))
      gatherApi
        .classify(batch)
        .then(({ classifications }) => {
          if (cancelled) return
          const m: Record<string, { category: GatherClass; priority: number }> = {}
          for (const c of classifications) m[c.id] = { category: c.category, priority: c.priority }
          setRouteMap(m)
        })
        .catch(() => {})
    }, 600)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [events])

  /* ---- Derived: real sources (Zone A) ---- */
  const sources: GSource[] = useMemo(() => {
    const inWindow = (iso: string) => now - new Date(iso).getTime() <= RATE_WINDOW_MS

    // MCP servers — rate/errors from real tool_call events in the buffer.
    const mcp: GSource[] = servers.map((s) => {
      const evs = events.filter((e) => e.glyph === 'tool' && e.server && e.server.toLowerCase() === s.name.toLowerCase())
      const recent = evs.filter((e) => inWindow(e.ts))
      const errs = evs.filter((e) => e.anomaly).length
      const rel = evs.length ? 1 - errs / evs.length : 1
      const status: GSourceStatus =
        !s.enabled
          ? 'paused'
          : s.connection.status === 'ERROR'
            ? 'error'
            : recent.length > 0
              ? 'active'
              : 'idle'
      return {
        id: s.id,
        kind: 'mcp',
        name: s.name,
        status,
        ratePerMin: recent.length,
        lastEventAt: latestOf(evs.map((e) => e.ts)),
        errorCount: errs,
        reliability: rel,
        detail: withRel(`${s.allowedTools.length} tools · ${s.connection.status.replaceAll('_', ' ').toLowerCase()}`, rel),
      }
    })

    // Webhooks — stats from trigger runs bound to each hook.
    const web: GSource[] = hooks.map((h) => {
      const trs = triggerRuns.filter((t) => t.hookId === h.id)
      const recent = trs.filter((t) => inWindow(t.createdAt))
      const errs = trs.filter((t) => t.status === 'FAILED').length
      const rel = trs.length ? 1 - errs / trs.length : 1
      return {
        id: h.id,
        kind: 'webhook',
        name: h.name,
        status: !h.enabled ? 'paused' : recent.length ? 'active' : 'idle',
        ratePerMin: recent.length,
        lastEventAt: latestOf(trs.map((t) => t.createdAt)),
        errorCount: errs,
        reliability: rel,
        detail: withRel(`${h.source.toLowerCase()} webhook`, rel),
      }
    })

    // Cron schedules — lastFiredAt + trigger-run stats.
    const cron: GSource[] = schedules.map((s) => {
      const trs = triggerRuns.filter((t) => t.scheduleId === s.id)
      const recent = trs.filter((t) => inWindow(t.createdAt))
      const errs = trs.filter((t) => t.status === 'FAILED').length
      const rel = trs.length ? 1 - errs / trs.length : 1
      return {
        id: s.id,
        kind: 'cron',
        name: s.name,
        status: !s.enabled ? 'paused' : recent.length ? 'active' : 'idle',
        ratePerMin: recent.length,
        lastEventAt: latestOf([s.lastFiredAt, ...trs.map((t) => t.createdAt)]),
        errorCount: errs,
        reliability: rel,
        detail: withRel(`cron ${s.cron}`, rel),
      }
    })

    return [...mcp, ...web, ...cron]
  }, [servers, hooks, schedules, triggerRuns, events, now])

  /* ---- Derived: metrics strip (real) ---- */
  const metrics = useMemo(() => {
    const last10 = events.filter((e) => now - new Date(e.ts).getTime() <= 10_000)
    const lastMin = events.filter((e) => now - new Date(e.ts).getTime() <= RATE_WINDOW_MS)
    return {
      perSec: last10.length / 10,
      perMin: lastMin.length,
      activeSources: sources.filter((s) => s.status === 'active').length,
      totalSources: sources.length,
      activeRuns: runs.filter((r) => r.status === 'RUNNING' || r.status === 'QUEUED').length,
      anomalies: lastMin.filter((e) => e.anomaly).length,
    }
  }, [events, sources, runs, now])

  /* Semantic routing summary: peak-priority-first classes across the buffer (D1). */
  const routeSummary = useMemo(() => {
    const by: Partial<Record<GatherClass, { count: number; maxP: number }>> = {}
    for (const id in routeMap) {
      const { category, priority } = routeMap[id]
      const cur = by[category] ?? { count: 0, maxP: 0 }
      by[category] = { count: cur.count + 1, maxP: Math.max(cur.maxP, priority) }
    }
    return (Object.entries(by) as [GatherClass, { count: number; maxP: number }][]).sort(
      (a, b) => b[1].maxP - a[1].maxP || b[1].count - a[1].count,
    )
  }, [routeMap])

  /* ---- Derived: filtered + sorted display slice ---- */
  const rows = useMemo(() => {
    const base = frozenEvents ?? events // frozen snapshot while paused
    const q = query.trim().toLowerCase()
    const filtered = base.filter((e) => {
      if (fSource !== 'all' && e.sourceName !== fSource) return false
      if (srcSel && !matchesSource(e, srcSel)) return false
      if (fKlass !== 'all' && e.klass !== fKlass) return false
      if (fUrgency === 'critical' && e.klass !== 'critical') return false
      if (fUrgency === 'high' && e.priority < 70) return false
      if (q && !`${e.type} ${e.sourceName} ${e.preview} ${e.server ?? ''}`.toLowerCase().includes(q)) return false
      return true
    })
    filtered.sort((a, b) => {
      const d = +new Date(b.ts) - +new Date(a.ts)
      return d !== 0 ? d : b.id.localeCompare(a.id)
    })
    return filtered.slice(0, DISPLAY)
  }, [events, frozenEvents, fSource, srcSel, fKlass, fUrgency, query])

  const sourceNames = useMemo(
    () => Array.from(new Set(events.map((e) => e.sourceName))).sort(),
    [events],
  )

  function resumeToTop() {
    setPaused(false)
    setFrozenEvents(null)
    setNewCount(0)
  }
  /* Office click-through: clicking a character filters the live stream to that
   * agent (run events carry the agent name as sourceName). Undone via the same
   * emitter Select that displays the active filter. */
  const handleOfficeAgentClick = useCallback(
    (agentId: string) => {
      const agent = agents.find((a) => a.id === agentId)
      if (!agent) return
      setFSource(agent.name)
      setSrcSel(null)
      if (paused) {
        // Mirror resumeToTop: unfreeze the snapshot and clear the new-count pill.
        setPaused(false)
        setFrozenEvents(null)
        setNewCount(0)
      }
    },
    [agents, paused],
  )
  function togglePause() {
    if (paused) resumeToTop()
    else {
      setPaused(true)
      setFrozenEvents(events) // freeze the current buffer snapshot
    }
  }

  /* ---- Loading (mirrors the real layout below: bar → hero → metrics → stream) ---- */
  if (!ready && workspaceId) {
    return (
      <div className="w-full space-y-4 p-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-8 w-52 rounded-xl" />
        </div>
        <Skeleton className="rounded-2xl" style={{ height: 'calc(min(48vh, 440px) + 6rem)' }} />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-[70px] rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-[28rem] rounded-2xl" />
      </div>
    )
  }

  const noWorkspace = workspaces && workspaces.length === 0

  return (
    <Reveal className="gather-root relative w-full space-y-4">
      <style>{`
        .gather-root::before{
          content:"";position:fixed;inset:0;pointer-events:none;z-index:-1;
          background-image:radial-gradient(circle at 1px 1px, color-mix(in oklab, var(--color-foreground) 8%, transparent) 1px, transparent 0);
          background-size:26px 26px;mask-image:radial-gradient(ellipse 80% 60% at 50% 0%, black, transparent 75%);
        }
        .gather-root::after{
          content:"";position:fixed;inset:0;pointer-events:none;z-index:-1;
          background:radial-gradient(55% 40% at 50% -4%, color-mix(in oklab, #22d3ee 16%, transparent), transparent 72%);
        }
        @keyframes gather-in{from{opacity:0;transform:translateX(-8px)}to{opacity:1;transform:none}}
        .gather-row{animation:gather-in .3s cubic-bezier(.2,.8,.2,1)}
        @keyframes rail-pulse{0%,100%{opacity:.5}50%{opacity:1}}
        @keyframes rail-in{0%{box-shadow:0 0 12px 1px rgb(34 211 238 / .85)}100%{box-shadow:0 0 0 0 transparent}}
        .gather-rail{animation:rail-in .9s ease-out}
        @keyframes flow-dash{to{stroke-dashoffset:-18}}
        .flow-line{stroke-dasharray:3 7;animation:flow-dash 1s linear infinite}
        @keyframes radar-sweep{to{transform:rotate(360deg)}}
        .radar-sweep{transform-box:view-box;transform-origin:480px 80px;animation:radar-sweep 5s linear infinite}
        @keyframes core-pulse{0%,100%{opacity:.35;transform:scale(1)}50%{opacity:.6;transform:scale(1.09)}}
        .core-halo{transform-box:view-box;transform-origin:480px 80px;animation:core-pulse 2.4s ease-in-out infinite}
        @keyframes node-pulse{0%,100%{opacity:.22}50%{opacity:.5}}
        .node-halo{animation:node-pulse 1.9s ease-in-out infinite}
        @keyframes eq{0%,100%{transform:scaleY(.3)}50%{transform:scaleY(1)}}
        .eq-bar{transform-origin:bottom;animation:eq .9s ease-in-out infinite}
      `}</style>

      {/* Command bar */}
      <header className="flex flex-wrap items-center justify-between gap-3" data-reveal>
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-blue-600 text-white shadow-lg shadow-cyan-500/30">
            <BroadcastIcon className="size-5" weight="fill" />
          </div>
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
              Gather
              <ConnChip conn={conn} />
            </h1>
            <p className="text-muted-foreground text-sm">
              Intelligence intake — real events from runs, tools &amp; triggers
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Select value={workspaceId} onValueChange={setWorkspaceId}>
            <SelectTrigger className="w-52">
              <CubeIcon className="size-4" />
              <SelectValue placeholder="Workspace" />
            </SelectTrigger>
            <SelectContent>
              {(workspaces ?? []).map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-xl bg-red-500/10 px-4 py-2.5 text-sm text-red-600 dark:text-red-400" data-reveal>
          <WarningCircleIcon className="size-4 shrink-0" />
          {error}
        </div>
      )}

      {noWorkspace ? (
        <div className="bg-card/60 ring-foreground/10 flex min-h-72 flex-col items-center justify-center gap-2 rounded-2xl text-center ring-1" data-reveal>
          <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
            <BroadcastIcon className="size-6" />
          </div>
          <h2 className="mt-2 text-lg font-semibold">No workspace to gather from</h2>
          <p className="text-muted-foreground max-w-sm text-sm">
            Create a workspace, connect tool servers or triggers, and run an agent — intake events start flowing here.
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
          {/* OpenCode Office — embedded pixel-agents webview (hero) */}
          <PixelAgentsOffice agents={agents} runs={runs} events={events} triggerRuns={triggerRuns} conn={conn} onAgentClick={handleOfficeAgentClick} />

          {/* Metrics strip (real) */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6" data-reveal>
            <Metric label="Events/sec" value={metrics.perSec < 0.1 ? '0' : metrics.perSec.toFixed(1)} icon={BroadcastIcon} />
            <Metric label="Events/min" value={String(metrics.perMin)} icon={LightningIcon} />
            <Metric label="Active sources" value={`${metrics.activeSources}/${metrics.totalSources}`} icon={PlugsConnectedIcon} />
            <Metric label="Active runs" value={String(metrics.activeRuns)} icon={RobotIcon} spin={metrics.activeRuns > 0} />
            <Metric label="Buffered events" value={String(events.length)} icon={CubeIcon} />
            <Metric label="Anomalies" value={String(metrics.anomalies)} icon={WarningIcon} tone={metrics.anomalies > 0 ? 'bad' : 'neutral'} />
          </div>

          {/* Semantic routing (D1): where the intake is flowing, by meaning */}
          {routeSummary.length > 0 && (
            <div data-reveal className="space-y-1.5">
              <p className="text-muted-foreground text-xs font-medium">
                Semantic routing — where the intake is flowing
              </p>
              <div className="flex flex-wrap gap-2">
                {routeSummary.map(([cat, s]) => (
                  <div
                    key={cat}
                    className={cn(
                      'flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                      routeTone(s.maxP),
                    )}
                    title={`peak priority ${s.maxP}`}
                  >
                    <span className="font-medium capitalize">{cat}</span>
                    <span className="tabular-nums opacity-70">{s.count}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Live intake stream */}
          <section className="bg-card/60 ring-foreground/10 flex min-h-[28rem] flex-col rounded-2xl ring-1 backdrop-blur-sm" data-reveal>
            {/* Filter bar (doubles as this panel's header, mirroring the office panel above) */}
            <div className="flex flex-wrap items-center gap-2 border-b p-3">
              <span className="text-muted-foreground mr-1 flex shrink-0 items-center gap-2 text-xs font-medium tracking-wide uppercase">
                <BroadcastIcon className="size-4" weight="bold" />
                Live intake
              </span>
              <FunnelIcon className="text-muted-foreground size-4 shrink-0" />
              <Select value={fSource} onValueChange={(v) => { setFSource(v); setSrcSel(null) }}>
                <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All emitters</SelectItem>
                  {sourceNames.map((n) => (
                    <SelectItem key={n} value={n}>{n}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={fKlass} onValueChange={setFKlass}>
                <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  {(['critical', 'alert', 'transactional', 'analytical', 'informational', 'system'] as GKlass[]).map((k) => (
                    <SelectItem key={k} value={k}>{k}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={fUrgency} onValueChange={setFUrgency}>
                <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any urgency</SelectItem>
                  <SelectItem value="critical">Critical only</SelectItem>
                  <SelectItem value="high">High priority</SelectItem>
                </SelectContent>
              </Select>
              <div className="relative min-w-32 flex-1">
                <MagnifyingGlassIcon className="text-muted-foreground absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search events…"
                  aria-label="Search events"
                  className="h-8 pl-7 text-xs"
                />
              </div>
              <Button
                variant={paused ? 'default' : 'outline'}
                size="sm"
                onClick={togglePause}
              >
                {paused ? <PlayIcon /> : <PauseIcon />}
                {paused ? 'Resume' : 'Pause'}
              </Button>
            </div>

            {/* New-events pill while paused */}
            {paused && newCount > 0 && (
              <button
                onClick={resumeToTop}
                className="bg-primary text-primary-foreground mx-auto mt-2 flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium shadow-md"
              >
                <BroadcastIcon className="size-3.5" />
                {newCount} new — resume
              </button>
            )}

            {/* Stream */}
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {rows.length === 0 ? (
                <div className="text-muted-foreground flex h-64 flex-col items-center justify-center gap-2 text-center text-xs">
                  <BroadcastIcon className="size-6 opacity-40" />
                  {events.length === 0 ? 'Listening for signals…' : 'No events match the current filters.'}
                </div>
              ) : (
                <ol className="space-y-0.5">
                  {rows.map((e) => (
                    <EventRow key={e.id} e={e} />
                  ))}
                </ol>
              )}
            </div>

            <footer className="text-muted-foreground flex items-center justify-between border-t px-3 py-2 text-[11px]">
              <span>
                {rows.length} of {events.length} events in view
                {paused && ' · paused'}
              </span>
              <span className="flex items-center gap-1">
                <CpuIcon className="size-3" />
                live activity stream
              </span>
            </footer>
          </section>
        </>
      )}
    </Reveal>
  )
}

export default function GatherPage() {
  return (
    <Suspense>
      <GatherPageInner />
    </Suspense>
  )
}

/* ================================================================== */
/* Sub-components                                                       */
/* ================================================================== */



/* ================================================================== */
/* OpenCode Office — embedded pixel-agents webview (iframe + bridge)   */
/* ================================================================== */

const PIXEL_AGENTS_SRC = '/pixel-agents/index.html?embed=1'

type HostStatus = 'working' | 'idle' | 'waiting' | 'done' | 'failed'

const HOST_STATUS: Record<WorkerState, HostStatus> = {
  work: 'working',
  idle: 'idle',
  done: 'done',
  fail: 'failed',
}

interface OfficeAgent {
  id: string
  name: string
  role: string
  palette: number
  hueShift: number
  state: WorkerState
  tool: string | null
  preview: string | null
}

/** Embeds the pixel-agents office (built into /public/pixel-agents) and drives
 *  it with live platform data over its parent-bridge postMessage protocol: one
 *  character per agent, status from that agent's runs, a live activity bubble
 *  from the latest run event, and a walk-over to a colleague on real
 *  delegations. Replaces the former hand-rolled sprite office entirely. */
function PixelAgentsOffice({
  agents,
  runs,
  events,
  triggerRuns,
  conn,
  onAgentClick,
}: {
  agents: Agent[]
  runs: Run[]
  events: GEvent[]
  triggerRuns: TenantTriggerRun[]
  conn: Conn
  onAgentClick?: (agentId: string) => void
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  // Separate from the page-level `conn`/`ready` polling state: this tracks only
  // whether the embedded office's own transport listener has come up.
  const [officeReady, setOfficeReady] = useState(false)
  const [officeTimedOut, setOfficeTimedOut] = useState(false)

  const model = useMemo<OfficeAgent[]>(() => {
    // Latest event per run drives the activity bubble.
    const lastEvt = new Map<string, GEvent>()
    for (const e of events) {
      const prev = lastEvt.get(e.sourceId)
      if (!prev || +new Date(e.ts) > +new Date(prev.ts)) lastEvt.set(e.sourceId, e)
    }

    const runsByAgent = new Map<string, Run[]>()
    for (const r of runs) {
      const arr = runsByAgent.get(r.agentId)
      if (arr) arr.push(r)
      else runsByAgent.set(r.agentId, [r])
    }

    return [...agents]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((a) => {
        const rs = (runsByAgent.get(a.id) ?? [])
          .slice()
          .sort((x, y) => +new Date(y.createdAt) - +new Date(x.createdAt))
        const running = rs.find((r) => r.status === 'RUNNING')
        const active = running ?? rs[0] ?? null
        const state: WorkerState = running ? 'work' : active ? workerState(active.status) : 'idle'
        const ev = active ? (lastEvt.get(active.id) ?? null) : null
        return {
          id: a.id,
          name: a.name,
          role: ROLE_LABEL[a.type] ?? a.type,
          palette: AGENT_PALETTE[a.type] ?? 5,
          hueShift: hueShiftOf(a.id),
          state,
          tool: state === 'work' && ev ? ev.glyph : null,
          // The real, human-readable message (progress text, tool args, file path,
          // token counts…) — updated live as run events stream in over SSE.
          preview: state === 'work' && ev ? ev.preview || ev.type : null,
        }
      })
  }, [agents, runs, events])

  // Structured delegation edges from AGENT_SWITCH events — each drives one
  // walk-over, keyed by the child run id (falls back to the event id).
  const edges = useMemo(() => {
    const out: { from: string; to: string; key: string }[] = []
    for (const e of events) {
      if (e.switchFromAgentId && e.switchToAgentId) {
        out.push({ from: e.switchFromAgentId, to: e.switchToAgentId, key: e.switchChildRunId ?? e.id })
      }
    }
    return out
  }, [events])

  const counts = useMemo(() => {
    const c: Record<WorkerState, number> = { work: 0, idle: 0, done: 0, fail: 0 }
    for (const w of model) c[w.state]++
    return c
  }, [model])

  const incoming = useMemo(
    () => triggerRuns.filter((t) => t.status === 'PENDING' || t.status === 'RUNNING').length,
    [triggerRuns],
  )

  const post = useCallback((msg: unknown) => {
    const m = msg as { type?: string; id?: string }
    const win = iframeRef.current?.contentWindow
    if (!win) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn('[OpenCodeOffice] iframe not mounted — dropped', m.type, m.id ?? '')
      }
      return
    }
    if (process.env.NODE_ENV !== 'production') {
      console.log('[OpenCodeOffice] → iframe', m.type, m.id ?? '', msg)
    }
    win.postMessage(msg, '*')
  }, [])

  // The embedded office announces readiness once its transport listener is up.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const t = (e.data as { type?: string } | null)?.type
      if (process.env.NODE_ENV !== 'production' && typeof t === 'string' && t.startsWith('pixel-agents:')) {
        console.log('[OpenCodeOffice] ← iframe', t, e.data)
      }
      if (t === 'pixel-agents:ready') {
        if (process.env.NODE_ENV !== 'production') {
          console.log('[OpenCodeOffice] office READY — will push initial state')
        }
        setOfficeReady(true)
      }
      // Click-through: the office sends back the ORIGINAL host agent id string.
      if (t === 'pixel-agents:agentClicked') {
        const id = (e.data as { id?: unknown }).id
        if (typeof id === 'string') onAgentClick?.(id)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [onAgentClick])

  // Ready-timeout guard: if the office transport never announces itself, swap
  // the skeleton for an inline error instead of spinning forever.
  useEffect(() => {
    if (officeReady) return
    const t = setTimeout(() => setOfficeTimedOut(true), 10_000)
    return () => clearTimeout(t)
  }, [officeReady])

  const sentVisits = useRef<Set<string>>(new Set())

  // Push the live model into the iframe whenever it changes (and on ready).
  useEffect(() => {
    if (!officeReady) return
    if (process.env.NODE_ENV !== 'production') {
      console.log(
        `[OpenCodeOffice] sync: ${model.length} agent(s)`,
        model.map((w) => `${w.name}=${w.state}${w.tool ? `(${w.tool})` : ''}`),
      )
    }
    if (process.env.NODE_ENV !== 'production' && model.length === 0) {
      console.warn('[OpenCodeOffice] no agents in model — office will be empty (check listAgents / workspace)')
    }
    post({
      type: 'pixel-agents:setState',
      agents: model.map((w) => ({ id: w.id, name: w.name, role: w.role, palette: w.palette, hueShift: w.hueShift })),
    })
    for (const w of model) {
      post({ type: 'pixel-agents:setStatus', id: w.id, status: HOST_STATUS[w.state] })
      if (w.state === 'work' && (w.preview || w.tool)) {
        post({
          type: 'pixel-agents:pushActivity',
          id: w.id,
          tool: w.tool ?? 'work',
          preview: w.preview ?? undefined,
          toolId: `act-${w.id}`,
        })
      } else {
        post({ type: 'pixel-agents:clearActivity', id: w.id })
      }
    }
    // Real delegations → walk-over, fired once per rising edge (then forgotten
    // when the delegation leaves the buffer, so a later one re-fires). Only
    // fired when both ends of the edge exist in the current model.
    const ids = new Set(model.map((w) => w.id))
    const activeVisits = new Set<string>()
    for (const edge of edges) {
      if (!ids.has(edge.from) || !ids.has(edge.to)) continue
      activeVisits.add(edge.key)
      if (!sentVisits.current.has(edge.key)) {
        sentVisits.current.add(edge.key)
        if (process.env.NODE_ENV !== 'production') {
          console.log(`[OpenCodeOffice] delegation: ${edge.from} → ${edge.to} (walk-over)`)
        }
        post({ type: 'pixel-agents:visitAgent', id: edge.from, targetId: edge.to })
      }
    }
    for (const k of [...sentVisits.current]) if (!activeVisits.has(k)) sentVisits.current.delete(k)
  }, [officeReady, model, edges, post])

  const totalAgents = model.length
  const working = model.filter((w) => w.state === 'work')

  return (
    <section
      data-reveal
      className="bg-card/60 ring-foreground/10 flex flex-col overflow-hidden rounded-2xl ring-1 backdrop-blur-sm"
    >
      {/* Header — identity + real connection state (was a hardcoded "live" pill;
       *  now the same ConnChip the command bar uses, so a degraded/offline
       *  intake surface is never silently misreported as live) + the tally. */}
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-muted-foreground flex items-center gap-2 text-xs font-medium tracking-wide uppercase">
            <TerminalWindowIcon className="size-4" weight="bold" />
            Agent office
          </div>
          <ConnChip conn={conn} />
          {incoming > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-500">
              <LightningIcon className="size-3" weight="fill" />
              {incoming} in
            </span>
          )}
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-[11px]">
          <span className="flex items-center gap-1" title="Actively running a task">
            <span aria-hidden className="size-1.5 rounded-full bg-cyan-400" />
            <span className="text-foreground font-mono font-semibold tabular-nums">{counts.work}</span> working
          </span>
          <span className="flex items-center gap-1" title="Most recent run succeeded">
            <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
            <span className="text-foreground font-mono font-semibold tabular-nums">{counts.done}</span> done
          </span>
          <span className="flex items-center gap-1" title="No active run right now">
            <span aria-hidden className="size-1.5 rounded-full bg-zinc-500" />
            <span className="text-foreground font-mono font-semibold tabular-nums">{counts.idle}</span> idle
          </span>
          <span className="flex items-center gap-1" title="Most recent run failed or timed out">
            <span aria-hidden className="size-1.5 rounded-full bg-red-500" />
            <span className="text-foreground font-mono font-semibold tabular-nums">{counts.fail}</span> failed
          </span>
        </div>
      </header>

      {/* Canvas — a dark mat/bezel bridges the theme-aware card into the office's
       *  fixed-dark pixel scene, so the iframe reads as a deliberately framed
       *  screen rather than a pasted-in embed. */}
      <div className="bg-[#0b0d12] p-1.5">
        <div className="relative overflow-hidden rounded-lg ring-1 ring-black/40">
          <iframe
            ref={iframeRef}
            src={PIXEL_AGENTS_SRC}
            title="Live agent office"
            className="block w-full border-0 bg-[#0e1116]"
            style={{ height: 'min(48vh, 440px)' }}
          />

          {/* Loading skeleton — until the embedded office's transport announces
           *  ready, or an inline error once the ready-timeout guard fires. */}
          {!officeReady && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0e1116]">
              {officeTimedOut ? (
                <>
                  <WarningCircleIcon className="text-muted-foreground size-5" />
                  <span className="text-muted-foreground text-[11px] font-medium">
                    Office failed to load — reload the page
                  </span>
                </>
              ) : (
                <>
                  <span className="size-2 rounded-full bg-cyan-400 [animation:rail-pulse_1.4s_ease-in-out_infinite]" />
                  <span className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Loading office…</span>
                </>
              )}
            </div>
          )}

          {/* Non-blocking overlays — never cover the whole canvas, so the scene
           *  (even quiet or stale) always stays visible underneath. */}
          {officeReady && conn === 'offline' ? (
            <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-[11px] font-medium text-amber-300 ring-1 ring-amber-500/30 backdrop-blur-sm">
                <WarningCircleIcon className="size-3.5" />
                Connection lost — showing last known state
              </span>
            </div>
          ) : (
            officeReady &&
            totalAgents === 0 && (
              <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-black/40 px-3 py-1 text-[11px] font-medium text-zinc-300 ring-1 ring-white/10 backdrop-blur-sm">
                  <RobotIcon className="size-3.5" />
                  No agents yet — the office is quiet
                </span>
              </div>
            )
          )}
        </div>
      </div>

      {/* The office is an opaque canvas — this bridges it for assistive tech,
       *  since the visual model has no other text representation on the page. */}
      <p className="sr-only">
        Agent office: {totalAgents} agent{totalAgents === 1 ? '' : 's'} tracked
        {totalAgents > 0 &&
          `, ${counts.work} working, ${counts.done} done, ${counts.idle} idle, ${counts.fail} failed`}
        .{' '}
        {working
          .map((w) => `${w.name}, ${w.role}, is ${w.preview ?? 'working'}.`)
          .join(' ')}
      </p>

      <footer className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-1.5 rounded-full bg-cyan-400" />
            working
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
            done
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-1.5 rounded-full bg-zinc-500" />
            idle
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-1.5 rounded-full bg-red-500" />
            failed
          </span>
        </div>
        <span>
          {totalAgents} agent{totalAgents === 1 ? '' : 's'} tracked
        </span>
      </footer>
    </section>
  )
}

function Metric({
  label,
  value,
  icon: Icon,
  spin,
  tone,
}: {
  label: string
  value: string
  icon: React.ComponentType<{ className?: string; weight?: 'bold' | 'fill' }>
  spin?: boolean
  tone?: 'neutral' | 'bad'
}) {
  return (
    <div className="bg-card/60 ring-foreground/10 rounded-2xl p-3 ring-1 backdrop-blur-sm transition-shadow hover:shadow-md">
      <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
        <Icon className={cn('size-3.5 shrink-0', spin && 'animate-spin')} weight="bold" />
        <span className="truncate">{label}</span>
      </div>
      <div className={cn('mt-1.5 truncate font-mono text-xl font-semibold tabular-nums', tone === 'bad' && 'text-red-600 dark:text-red-400')}>
        {value}
      </div>
    </div>
  )
}

/* Live intake connection chip (spec §5). Icon + text, never colour-alone, and
 * announced to assistive tech so a dropped stream isn't a silent degrade. */
const CONN_META: Record<Conn, { label: string; dot: string; chip: string; ping: boolean }> = {
  connecting: { label: 'connecting', dot: 'bg-amber-500', chip: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', ping: false },
  live: { label: 'LIVE', dot: 'bg-emerald-500', chip: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400', ping: true },
  degraded: { label: 'degraded', dot: 'bg-amber-500', chip: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', ping: false },
  offline: { label: 'offline', dot: 'bg-zinc-400', chip: 'bg-zinc-500/10 text-zinc-500', ping: false },
}

function ConnChip({ conn }: { conn: Conn }) {
  const m = CONN_META[conn]
  return (
    <span
      role="status"
      aria-live="polite"
      title={`Intake stream: ${m.label}`}
      className={cn('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium', m.chip)}
    >
      <span className="relative flex size-2">
        {m.ping && <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-75', m.dot)} />}
        <span className={cn('relative inline-flex size-2 rounded-full', m.dot)} />
      </span>
      {m.label}
    </span>
  )
}

function EventRow({ e }: { e: GEvent }) {
  const [open, setOpen] = useState(false)
  const k = KLASS[e.klass]
  const Glyph = GLYPH_ICON[e.glyph]
  const urgent = e.priority >= 80
  return (
    <li
      role="button"
      tabIndex={0}
      aria-expanded={open}
      className={cn(
        'gather-row hover:bg-muted/40 focus-visible:ring-ring/50 flex cursor-pointer flex-col rounded-lg px-2 py-1.5 transition-all outline-none hover:translate-x-0.5 focus-visible:ring-2',
        urgent && 'bg-amber-500/5',
      )}
      onClick={() => setOpen((v) => !v)}
      onKeyDown={(ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault()
          setOpen((v) => !v)
        }
      }}
    >
      <div className="flex items-center gap-2.5">
        <span className={cn('gather-rail h-6 w-[3px] shrink-0 rounded-full', k.rail, urgent && k.glow)} />
        <Glyph className="text-muted-foreground size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium">{e.type}</span>
            {e.anomaly && (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-red-500/10 px-1.5 text-[10px] font-medium text-red-600 dark:text-red-400">
                <WarningIcon className="size-2.5" /> anomaly
              </span>
            )}
          </div>
          <div className="text-muted-foreground truncate text-[11px]">
            <span className="font-mono">{e.sourceName}</span>
            {e.preview && <span> · {e.preview}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge className={cn('hidden border-0 px-1.5 py-0 text-[10px] sm:inline-flex', k.chip)}>{e.klass}</Badge>
          {e.sizeBytes > 0 && <span className="text-muted-foreground font-mono text-[10px]">{fmtBytes(e.sizeBytes)}</span>}
          <span className="text-muted-foreground w-8 text-right font-mono text-[10px]">{timeAgo(e.ts)}</span>
        </div>
      </div>
      {open && (
        <div className="text-muted-foreground mt-1.5 ml-5 grid gap-1 rounded-lg border border-dashed p-2 text-[11px]">
          <div className="break-words whitespace-pre-wrap">{e.preview || '(no payload preview)'}</div>
          <div className="flex flex-wrap gap-x-4 gap-y-0.5 font-mono">
            <span>klass: {e.klass}</span>
            <span>priority: {e.priority}</span>
            <span>→ {e.destination}</span>
            {e.server && <span>server: {e.server}</span>}
          </div>
        </div>
      )}
    </li>
  )
}

