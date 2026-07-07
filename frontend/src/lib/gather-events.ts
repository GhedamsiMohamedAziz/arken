/**
 * GATHER intake domain model + pure mapping logic.
 *
 * Extracted from `app/dashboard/gather/page.tsx` so the translation layer
 * (backend `RunEvent` / `TenantTriggerRun` → `GEvent`) is unit-testable in
 * isolation. View-only concerns (icon maps, class palette, animation) stay in
 * the page component.
 *
 * Lean subset of docs/GATHER.md — only what Zone A/B/D actually consume.
 */
import type { RunEvent, TenantTriggerRun } from '@/lib/platform-api'

export type GKlass =
  | 'critical'
  | 'alert'
  | 'transactional'
  | 'analytical'
  | 'informational'
  | 'system'

export interface GEvent {
  id: string // dedupe key: `${runId}:${seq}` | `trg:${id}` | `run:${id}`
  ts: string
  sourceId: string
  sourceName: string
  glyph: 'run' | 'tool' | 'llm' | 'file' | 'progress' | 'switch' | 'trigger'
  type: string
  klass: GKlass
  priority: number // 0..100
  preview: string
  sizeBytes: number
  server?: string // present on tool events — powers per-MCP-source rate in Zone A
  destination: 'agent' | 'workflow' | 'memory' | 'external'
  anomaly: boolean
  // Structured delegation edge — present on AGENT_SWITCH events only. Drives
  // the office walk-over (host → iframe visitAgent) without string-scanning.
  switchFromAgentId?: string
  switchToAgentId?: string
  switchChildRunId?: string
}

export type GSourceKind = 'mcp' | 'webhook' | 'cron'
export type GSourceStatus = 'active' | 'idle' | 'paused' | 'error'

export interface GSource {
  id: string
  kind: GSourceKind
  name: string
  status: GSourceStatus
  ratePerMin: number
  lastEventAt: string | null
  errorCount: number
  reliability: number // 0..1
  detail: string
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

export function fmtBytes(n: number): string {
  if (n <= 0) return '—'
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`
  return `${(n / (1024 * 1024)).toFixed(1)}MB`
}

export function timeAgo(iso: string): string {
  const sec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 2) return 'now'
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

/** Most-recent timestamp from a list — the buffer is not globally time-sorted,
 *  so never assume index 0 is newest. */
export function latestOf(times: (string | null | undefined)[]): string | null {
  let best: string | null = null
  for (const t of times) if (t && (!best || +new Date(t) > +new Date(best))) best = t
  return best
}

/** Append a reliability figure to a source's detail line when below 100%. */
export function withRel(base: string, reliability: number): string {
  return reliability < 1 ? `${base} · ${Math.round(reliability * 100)}% ok` : base
}

/* ------------------------------------------------------------------ */
/* RunEvent → GEvent (faithful to backend/src/events/types.ts)         */
/* ------------------------------------------------------------------ */

export function mapRunEvent(runId: string, sourceName: string, ev: RunEvent): GEvent | null {
  const p = ev.payload as Record<string, unknown>
  const base = {
    id: `${runId}:${ev.seq}`,
    ts: ev.createdAt,
    sourceId: runId,
    sourceName,
    destination: 'agent' as const,
  }
  switch (ev.type) {
    case 'RUN_STARTED':
      return { ...base, glyph: 'run', type: 'run started', klass: 'system', priority: 20, preview: `${String(p.agentType ?? '').toLowerCase()} · ${String(p.model ?? '')}`, sizeBytes: 0, anomaly: false }
    case 'RUN_PROGRESS':
      return { ...base, glyph: 'progress', type: 'progress', klass: 'informational', priority: 25, preview: String(p.message ?? ''), sizeBytes: 0, anomaly: false }
    case 'LLM_CALL':
      return { ...base, glyph: 'llm', type: `llm · ${String(p.model ?? '')}`, klass: 'analytical', priority: 45, preview: `${p.inputTokens ?? 0}→${p.outputTokens ?? 0} tok · ${p.durationMs ?? 0}ms · ${String(p.provider ?? '')}`, sizeBytes: 0, anomaly: false }
    case 'TOOL_CALL': {
      const ok = p.success === true
      return { ...base, glyph: 'tool', type: `${String(p.server ?? '')}/${String(p.tool ?? '')}`, klass: ok ? 'transactional' : 'alert', priority: ok ? 40 : 82, preview: String(p.argsSummary ?? ''), sizeBytes: Number(p.resultBytes ?? 0), server: String(p.server ?? ''), anomaly: !ok }
    }
    case 'FILE_WRITE':
      return { ...base, glyph: 'file', type: 'file write', klass: 'transactional', priority: 35, preview: String(p.path ?? ''), sizeBytes: Number(p.bytes ?? 0), destination: 'memory', anomaly: false }
    case 'AGENT_SWITCH':
      return {
        ...base,
        glyph: 'switch',
        type: 'delegate',
        klass: 'system',
        priority: 30,
        preview: `depth ${p.depth ?? 0}`,
        sizeBytes: 0,
        destination: 'workflow',
        anomaly: false,
        switchFromAgentId: typeof p.fromAgentId === 'string' ? p.fromAgentId : undefined,
        switchToAgentId: typeof p.toAgentId === 'string' ? p.toAgentId : undefined,
        switchChildRunId: typeof p.childRunId === 'string' ? p.childRunId : undefined,
      }
    case 'RUN_COMPLETED':
      return { ...base, glyph: 'run', type: 'run completed', klass: 'system', priority: 20, preview: `exit ${p.exitCode ?? '—'} · ${p.outputChars ?? 0} chars`, sizeBytes: 0, anomaly: false }
    case 'RUN_FAILED':
      return { ...base, glyph: 'run', type: 'run failed', klass: 'critical', priority: 95, preview: String(p.errorMessage ?? p.reason ?? 'failed'), sizeBytes: 0, anomaly: true }
    default:
      return null
  }
}

export function mapTriggerRun(t: TenantTriggerRun): GEvent {
  // Represent the real status, not just failed/other. Keying the id by status
  // lets a trigger's PENDING→SUCCESS transition surface as distinct intake
  // events instead of freezing at its first-seen "0 run(s)" snapshot.
  const meta =
    t.status === 'FAILED'
      ? { klass: 'critical' as GKlass, priority: 90, anomaly: true, preview: t.errorMessage ?? 'trigger failed' }
      : t.status === 'CANCELLED'
        ? { klass: 'system' as GKlass, priority: 25, anomaly: false, preview: 'cancelled' }
        : t.status === 'PENDING' || t.status === 'RUNNING'
          ? { klass: 'informational' as GKlass, priority: 40, anomaly: false, preview: `${t.status.toLowerCase()}…` }
          : { klass: 'transactional' as GKlass, priority: 50, anomaly: false, preview: `${t.runIds.length} run(s) · ${t.executionIds.length} exec` }
  return {
    id: `trg:${t.id}:${t.status}`,
    ts: t.createdAt,
    sourceId: t.hookId ?? t.scheduleId ?? t.id,
    sourceName: t.source,
    glyph: 'trigger',
    type: `${t.triggerType.toLowerCase()} trigger`,
    klass: meta.klass,
    priority: meta.priority,
    preview: meta.preview,
    sizeBytes: 0,
    destination: 'external',
    anomaly: meta.anomaly,
  }
}

/** Does an event belong to the selected Zone-A source? Each source kind lives
 *  in a different event field: MCP name is in `e.server`, while webhook/cron
 *  trigger events carry the hook/schedule id in `e.sourceId`. */
export function matchesSource(e: GEvent, sel: { kind: GSourceKind; id: string; name: string }): boolean {
  if (sel.kind === 'mcp') return !!e.server && e.server.toLowerCase() === sel.name.toLowerCase()
  return e.sourceId === sel.id
}
