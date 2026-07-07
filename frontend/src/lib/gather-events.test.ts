import { describe, expect, it } from 'vitest'
import type { RunEvent, RunEventType, TenantTriggerRun } from '@/lib/platform-api'
import {
  fmtBytes,
  latestOf,
  mapRunEvent,
  mapTriggerRun,
  matchesSource,
  type GEvent,
} from '@/lib/gather-events'

const ISO = '2026-07-06T00:00:00.000Z'

/* fixtures ---------------------------------------------------------- */

const runEvent = (type: RunEventType, payload: Record<string, unknown> = {}, seq = 1): RunEvent => ({
  seq,
  type,
  payload,
  createdAt: ISO,
})

/** map + assert non-null, so tests read cleanly without `!`. */
const mapped = (type: RunEventType, payload: Record<string, unknown> = {}, seq = 1): GEvent => {
  const g = mapRunEvent('run_1', 'developer', runEvent(type, payload, seq))
  if (!g) throw new Error(`expected a mapping for ${type}`)
  return g
}

const triggerRun = (over: Partial<TenantTriggerRun> = {}): TenantTriggerRun => ({
  id: 'tr_1',
  triggerType: 'GMAIL',
  source: 'gmail',
  status: 'SUCCESS',
  retryCount: 0,
  hookId: null,
  scheduleId: null,
  errorMessage: null,
  extRunId: null,
  runIds: [],
  executionIds: [],
  costUsd: 0,
  startedAt: null,
  finishedAt: null,
  createdAt: ISO,
  ...over,
})

const gEvent = (over: Partial<GEvent> = {}): GEvent => ({
  id: 'x',
  ts: ISO,
  sourceId: 's',
  sourceName: 'n',
  glyph: 'tool',
  type: 't',
  klass: 'system',
  priority: 0,
  preview: '',
  sizeBytes: 0,
  destination: 'agent',
  anomaly: false,
  ...over,
})

/* mapRunEvent ------------------------------------------------------- */

describe('mapRunEvent', () => {
  it('keys id as `${runId}:${seq}` and carries ts + sourceName', () => {
    const g = mapped('RUN_STARTED', {}, 7)
    expect(g.id).toBe('run_1:7')
    expect(g.sourceId).toBe('run_1')
    expect(g.sourceName).toBe('developer')
    expect(g.ts).toBe(ISO)
  })

  it('RUN_STARTED → system/20, agentType lowercased into preview', () => {
    const g = mapped('RUN_STARTED', { agentType: 'DEVELOPER', model: 'claude-opus' })
    expect(g).toMatchObject({ glyph: 'run', klass: 'system', priority: 20, destination: 'agent', anomaly: false })
    expect(g.preview).toBe('developer · claude-opus')
  })

  it('RUN_PROGRESS → informational/25', () => {
    const g = mapped('RUN_PROGRESS', { message: 'compiling' })
    expect(g).toMatchObject({ glyph: 'progress', klass: 'informational', priority: 25, anomaly: false })
    expect(g.preview).toBe('compiling')
  })

  it('LLM_CALL → analytical/45 with token+latency preview', () => {
    const g = mapped('LLM_CALL', { model: 'claude', inputTokens: 10, outputTokens: 20, durationMs: 500, provider: 'anthropic' })
    expect(g).toMatchObject({ glyph: 'llm', klass: 'analytical', priority: 45 })
    expect(g.type).toBe('llm · claude')
    expect(g.preview).toBe('10→20 tok · 500ms · anthropic')
  })

  it('TOOL_CALL success → transactional/40, not an anomaly, server + bytes carried', () => {
    const g = mapped('TOOL_CALL', { server: 'github', tool: 'list_repos', success: true, resultBytes: 2048, argsSummary: 'owner=acme' })
    expect(g).toMatchObject({ glyph: 'tool', klass: 'transactional', priority: 40, anomaly: false, server: 'github', sizeBytes: 2048 })
    expect(g.type).toBe('github/list_repos')
  })

  it('TOOL_CALL failure → alert/82 and flagged as anomaly', () => {
    const g = mapped('TOOL_CALL', { server: 'slack', tool: 'post', success: false })
    expect(g).toMatchObject({ klass: 'alert', priority: 82, anomaly: true })
  })

  it('TOOL_CALL with a missing/non-true success is treated as failure', () => {
    expect(mapped('TOOL_CALL', { server: 'x', tool: 'y' }).anomaly).toBe(true)
  })

  it('FILE_WRITE → transactional, routed to memory, bytes carried', () => {
    const g = mapped('FILE_WRITE', { path: '/workspace/a.ts', bytes: 120 })
    expect(g).toMatchObject({ glyph: 'file', klass: 'transactional', destination: 'memory', sizeBytes: 120 })
    expect(g.preview).toBe('/workspace/a.ts')
  })

  it('AGENT_SWITCH → system, routed to workflow', () => {
    const g = mapped('AGENT_SWITCH', { depth: 2 })
    expect(g).toMatchObject({ glyph: 'switch', klass: 'system', destination: 'workflow' })
    expect(g.preview).toBe('depth 2')
  })

  it('AGENT_SWITCH carries the structured from/to/childRun ids', () => {
    const g = mapped('AGENT_SWITCH', { fromAgentId: 'ag_1', toAgentId: 'ag_2', childRunId: 'run_2', depth: 1 })
    expect(g.switchFromAgentId).toBe('ag_1')
    expect(g.switchToAgentId).toBe('ag_2')
    expect(g.switchChildRunId).toBe('run_2')
  })

  it('AGENT_SWITCH without structured ids leaves them undefined (no edge)', () => {
    const g = mapped('AGENT_SWITCH', { depth: 0 })
    expect(g.switchFromAgentId).toBeUndefined()
    expect(g.switchToAgentId).toBeUndefined()
    expect(g.switchChildRunId).toBeUndefined()
  })

  it('RUN_COMPLETED → system/20', () => {
    const g = mapped('RUN_COMPLETED', { exitCode: 0, outputChars: 42 })
    expect(g).toMatchObject({ glyph: 'run', klass: 'system', priority: 20, anomaly: false })
  })

  it('RUN_FAILED → critical/95, anomaly, error surfaced in preview', () => {
    const g = mapped('RUN_FAILED', { errorMessage: 'boom' })
    expect(g).toMatchObject({ glyph: 'run', klass: 'critical', priority: 95, anomaly: true })
    expect(g.preview).toBe('boom')
  })

  it('unknown event type → null (dropped, not rendered)', () => {
    expect(mapRunEvent('run_1', 'dev', runEvent('MYSTERY' as RunEventType))).toBeNull()
  })

  it('tolerates a fully empty payload without throwing', () => {
    expect(() => mapped('LLM_CALL', {})).not.toThrow()
    expect(mapped('LLM_CALL', {}).preview).toBe('0→0 tok · 0ms · ')
  })
})

/* mapTriggerRun ----------------------------------------------------- */

describe('mapTriggerRun', () => {
  it('FAILED → critical/90 anomaly, error surfaced', () => {
    const g = mapTriggerRun(triggerRun({ status: 'FAILED', errorMessage: 'quota exceeded' }))
    expect(g).toMatchObject({ klass: 'critical', priority: 90, anomaly: true, glyph: 'trigger', destination: 'external' })
    expect(g.preview).toBe('quota exceeded')
  })

  it('FAILED with no errorMessage falls back to "trigger failed"', () => {
    expect(mapTriggerRun(triggerRun({ status: 'FAILED' })).preview).toBe('trigger failed')
  })

  it('CANCELLED → system/25', () => {
    expect(mapTriggerRun(triggerRun({ status: 'CANCELLED' }))).toMatchObject({ klass: 'system', priority: 25, anomaly: false, preview: 'cancelled' })
  })

  it('PENDING / RUNNING → informational/40 with an ellipsis preview', () => {
    expect(mapTriggerRun(triggerRun({ status: 'PENDING' }))).toMatchObject({ klass: 'informational', priority: 40, preview: 'pending…' })
    expect(mapTriggerRun(triggerRun({ status: 'RUNNING' })).preview).toBe('running…')
  })

  it('SUCCESS → transactional/50 with run + exec counts', () => {
    const g = mapTriggerRun(triggerRun({ status: 'SUCCESS', runIds: ['r1', 'r2'], executionIds: ['e1'] }))
    expect(g).toMatchObject({ klass: 'transactional', priority: 50, anomaly: false })
    expect(g.preview).toBe('2 run(s) · 1 exec')
  })

  it('keys id by status so a PENDING→SUCCESS transition is two distinct events', () => {
    expect(mapTriggerRun(triggerRun({ status: 'PENDING' })).id).toBe('trg:tr_1:PENDING')
    expect(mapTriggerRun(triggerRun({ status: 'SUCCESS' })).id).toBe('trg:tr_1:SUCCESS')
  })

  it('sourceId prefers hookId, then scheduleId, then the run id', () => {
    expect(mapTriggerRun(triggerRun({ hookId: 'h1' })).sourceId).toBe('h1')
    expect(mapTriggerRun(triggerRun({ hookId: null, scheduleId: 's1' })).sourceId).toBe('s1')
    expect(mapTriggerRun(triggerRun({ hookId: null, scheduleId: null })).sourceId).toBe('tr_1')
  })

  it('lowercases triggerType into the display type', () => {
    expect(mapTriggerRun(triggerRun({ triggerType: 'GITHUB' })).type).toBe('github trigger')
  })
})

/* matchesSource ----------------------------------------------------- */

describe('matchesSource', () => {
  it('mcp: matches on server name, case-insensitive', () => {
    const e = gEvent({ server: 'GitHub' })
    expect(matchesSource(e, { kind: 'mcp', id: 'srv_1', name: 'github' })).toBe(true)
    expect(matchesSource(e, { kind: 'mcp', id: 'srv_1', name: 'slack' })).toBe(false)
  })

  it('mcp: an event without a server never matches', () => {
    expect(matchesSource(gEvent({ server: undefined }), { kind: 'mcp', id: 'srv_1', name: 'github' })).toBe(false)
  })

  it('webhook/cron: matches on sourceId, not name', () => {
    const e = gEvent({ sourceId: 'hook_1', server: undefined })
    expect(matchesSource(e, { kind: 'webhook', id: 'hook_1', name: 'anything' })).toBe(true)
    expect(matchesSource(e, { kind: 'cron', id: 'hook_2', name: 'anything' })).toBe(false)
  })
})

/* helpers ----------------------------------------------------------- */

describe('latestOf', () => {
  it('returns the most recent timestamp, ignoring null/undefined', () => {
    expect(latestOf([null, '2026-01-01T00:00:00Z', undefined, '2026-02-01T00:00:00Z'])).toBe('2026-02-01T00:00:00Z')
  })
  it('is order-independent (buffer is not time-sorted)', () => {
    expect(latestOf(['2026-03-01T00:00:00Z', '2026-01-01T00:00:00Z'])).toBe('2026-03-01T00:00:00Z')
  })
  it('returns null when there is nothing usable', () => {
    expect(latestOf([])).toBeNull()
    expect(latestOf([null, undefined])).toBeNull()
  })
})

describe('fmtBytes', () => {
  it('renders an em-dash for zero or negative', () => {
    expect(fmtBytes(0)).toBe('—')
    expect(fmtBytes(-5)).toBe('—')
  })
  it('renders B / KB / MB across the thresholds', () => {
    expect(fmtBytes(512)).toBe('512B')
    expect(fmtBytes(2048)).toBe('2.0KB')
    expect(fmtBytes(1.5 * 1024 * 1024)).toBe('1.5MB')
  })
})
