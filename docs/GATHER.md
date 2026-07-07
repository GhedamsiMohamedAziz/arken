# GATHER — Intelligence Intake Module

**Product & engineering specification — implementation-ready**
Route: `/dashboard/gather` · Owner: Platform / Frontend · Status: spec

GATHER is the **sensory system** of the Arken platform: the layer that collects
raw data from every internal and external source, turns unstructured input into
structured, typed events, and routes those events in real time to agents,
workflows, and memory. Cockpit answers *"what is the platform doing right now?"*;
GATHER answers *"what is coming in, and where is it going?"*.

This document is written so a senior frontend engineer can build the module
without additional design input. It specifies the data model, the four UI zones,
the real-time protocol, every animation, the interaction model, and the exact
Tailwind/design tokens to use. Section 17 is a mandatory honesty check: which
panels are backed by real data on today's backend, and which require new
instrumentation before they may show anything at all (**no fabricated values,
ever** — empty/`à connecter` states instead).

---

## 1. Core purpose

GATHER is responsible for five jobs:

1. **Collect** — pull/receive raw data from many source types (webhooks, MCP
   servers, cron triggers, APIs, files, chat, scrapers, SaaS connectors).
2. **Normalize** — transform heterogeneous payloads into one canonical
   `GatherEvent` shape with a stable envelope.
3. **Enrich & classify** — attach semantic class, priority, relevance,
   anomaly/duplication flags, and (optionally) embeddings.
4. **Route** — dispatch each event to one or more destinations (agent run,
   workflow execution, memory/knowledge store, analytics sink).
5. **Feed downstream in real time** — every accepted event is pushed to
   subscribers over WebSocket with no page refresh.

GATHER is **read-first**: the primary UI is observability. Write actions
(pause a source, block/allow, manual route, define a rule, replay) are
secondary and always explicit.

---

## 2. Canonical data model

All UI is a pure function of these types. Define them in
`frontend/src/lib/gather-types.ts`.

```ts
export type SourceKind =
  | 'webhook' | 'mcp' | 'cron' | 'rest' | 'graphql'
  | 'database' | 'file' | 'email' | 'chat' | 'scraper' | 'saas'

export type SourceStatus = 'active' | 'idle' | 'paused' | 'degraded' | 'error'

export interface GatherSource {
  id: string
  kind: SourceKind
  name: string                 // e.g. "github:webhook", "Github" (MCP), "daily-report" (cron)
  status: SourceStatus
  ratePerMin: number           // events/min over the trailing window
  lastEventAt: string | null   // ISO
  latencyMs: number | null     // source→ingest latency, p50
  reliability: number          // 0..1 (1 - errorRate over window)
  errorCount: number           // trailing window
  enabled: boolean             // allow/block toggle
  lastPayloadPreview?: unknown  // for hover "preview last payload"
}

export type EventClass =
  | 'critical' | 'alert' | 'transactional' | 'analytical'
  | 'informational' | 'system'

export type Destination = 'agent' | 'workflow' | 'memory' | 'analytics' | 'external'

export interface GatherEvent {
  id: string                   // ULID (monotonic — used for ordering & replay cursor)
  ts: string                   // ISO ingest timestamp
  sourceId: string
  sourceName: string
  type: string                 // domain event type e.g. "push", "issue.opened", "message"
  klass: EventClass
  priority: number             // 0..100 (drives glow intensity & sort in urgent mode)
  confidence: number           // 0..1 classifier confidence
  relevance: number            // 0..1
  sizeBytes: number
  payloadPreview: string       // first ~140 chars, already redacted server-side
  routedTo: Destination[]      // may be empty until routing completes
  targetRef?: { id: string; label: string } | null  // concrete run/execution/doc
  flags: {
    anomaly: boolean
    duplicate: boolean
    replayed: boolean
  }
  clusterKey?: string          // events sharing a key collapse into a group in the stream
}

export type PipelineStageId =
  | 'ingest' | 'clean' | 'parse' | 'enrich' | 'embed' | 'classify' | 'route'

export interface PipelineStage {
  id: PipelineStageId
  label: string
  throughputPerSec: number
  queueDepth: number
  p50Ms: number
  errorRate: number            // 0..1
  activeWorkers: number
  bottleneck: boolean          // queueDepth over threshold OR slowest stage
}

export interface RoutingNode {
  id: string
  kind: Destination | 'core'
  label: string
  volume: number               // events in trailing window (node weight)
}

export interface RoutingEdge {
  from: string; to: string
  volume: number               // → edge thickness
  klass: EventClass            // → edge color
  latencyMs: number            // → dash animation speed
}

export interface GatherMetrics {
  eventsPerSec: number
  ingestLatencyMs: number
  processLatencyMs: number
  queueDepth: number
  errorRate: number
  systemLoad: number           // 0..1
}

/** One coherent view of the whole module at a point in time. */
export interface GatherSnapshot {
  sources: GatherSource[]
  stages: PipelineStage[]
  graph: { nodes: RoutingNode[]; edges: RoutingEdge[] }
  metrics: GatherMetrics
  serverTs: string
}
```

### WebSocket protocol

Endpoint: `wss://<host>/api/gather/stream?workspaceId=…` (bearer token in the
first message or `Sec-WebSocket-Protocol`). All frames are JSON.

```ts
// server → client
type ServerFrame =
  | { t: 'snapshot'; data: GatherSnapshot }          // sent on connect + every 5s as reconciliation
  | { t: 'event'; data: GatherEvent }                // one accepted event
  | { t: 'metrics'; data: GatherMetrics }            // ~1 Hz
  | { t: 'source'; data: GatherSource }              // a source changed status/rate
  | { t: 'stage'; data: PipelineStage }              // a stage changed
  | { t: 'ack'; ref: string }                        // response to a client command

// client → server
type ClientFrame =
  | { t: 'subscribe'; filters: StreamFilters }
  | { t: 'pause' } | { t: 'resume' }
  | { t: 'setSource'; id: string; enabled: boolean }
  | { t: 'route'; eventId: string; to: Destination }         // manual route
  | { t: 'replay'; from: string; to?: string; speed: number } // cursor = event id
  | { t: 'backfill'; from: string; to: string }              // historical load
  | { t: 'rule'; rule: FilterRule }                          // persist a filter/route rule
```

Contract rules the frontend depends on:

- **`snapshot` is authoritative**: on receipt, replace source/stage/graph/metrics
  state wholesale (events are append-only and never come from snapshot).
- **`event` ordering** follows ULID; the client tolerates out-of-order by
  inserting by `id` into a bounded ring buffer (`MAX_EVENTS = 500`).
- **Redaction is server-side**: `payloadPreview` and `lastPayloadPreview` are
  already stripped of secrets. The client never receives raw tokens.

---

## 3. Layout structure

### Route & shell

`app/dashboard/gather/page.tsx`, rendered inside the existing dashboard shell
(sidebar + top nav). Add a sidebar entry **Gather** (icon: `RadarIcon`) directly
under **Cockpit**.

### Desktop (≥ 1280px) — the command grid

```
┌───────────────────────────────────────────────────────────────────────────┐
│  Command bar: title · workspace selector · ⏸ pause · ⚙ filters · ● LIVE      │
├───────────────┬───────────────────────────────────┬───────────────────────┤
│  A. SOURCES   │   B. LIVE INTAKE STREAM            │   C. PROCESSING        │
│  (280px)      │   (fluid, min 0)                   │   (300px)              │
│               │                                    │                        │
│  source list  │   flowing event feed + filters     │   vertical pipeline    │
│  (scroll)     │   (virtualized)                    │   7 stages             │
│               │                                    │                        │
├───────────────┴───────────────────────────────────┴───────────────────────┤
│  D. INTELLIGENCE ROUTING MAP (full width, 320px tall, React Flow)           │
└───────────────────────────────────────────────────────────────────────────┘
```

CSS grid: `grid-cols-[280px_minmax(0,1fr)_300px] grid-rows-[auto_minmax(0,1fr)_320px]`,
`gap-4`, page `p-4`. Zone D spans all three columns (`col-span-3`). The middle
row uses `minmax(0,1fr)` so B/A/C scroll internally, not the page.

### Tablet (768–1279px)

Collapse to two columns. Row 1: A (left, 260px) + B (fluid). Row 2: C full width
(pipeline becomes horizontal — 7 stages left→right). Row 3: D full width.
Sources panel A becomes collapsible (chevron) to give B more room.

### Mobile (< 768px)

Single column, tabbed. A segmented control pins under the command bar:
`Stream · Sources · Pipeline · Routing`. Default tab = **Stream** (B). Each tab
is the corresponding zone at full width. The routing map (D) switches to a
vertical list of `from → to` rows (graph is not usable at < 400px). Pause and
filters live in a bottom sheet triggered from the command bar.

### Spacing / radius / surfaces (reuse the app's tokens)

- Radius: `rounded-2xl` panels, `rounded-xl` cards, `rounded-full` pills/dots
  (matches the platform's pill/full-radius preset).
- Surface: `bg-card/60 ring-1 ring-foreground/10 backdrop-blur-sm` (glass).
- Spacing scale: 4 / 8 / 12 / 16 / 24 px (`gap-1..gap-6`). Panel padding `p-4`.
- Elevation: rest = ring only; hover = `shadow-md`; active/live = colored ring
  (`ring-blue-500/40`) + outer glow via `shadow-[0_0_24px_-6px] shadow-blue-500/40`.

---

## 4. Visual identity

GATHER is the one place the app leans fully into the "command center" aesthetic
while staying inside the existing design system (blue primary, theme-aware).

- **Background field**: fixed dot-grid (26px) with a radial mask fading to the
  edges — same technique as Cockpit (`.gather-root::before`). Above it, a faint
  animated **radar sweep** conic-gradient rotating 20s behind Zone D only.
- **Neon accents**: blue `#3b82f6` (primary flows), cyan `#22d3ee` (ingest),
  violet `#8b5cf6` (memory/embeddings). These are used **only** for motion and
  edges — text stays on ink tokens (`text-foreground` / `muted-foreground`),
  never neon, for legibility.
- **Event particles**: in Zone B, each incoming event enters as a small glowing
  dot on the left gutter that "docks" into its row (see §14). High-priority
  events (`priority ≥ 80`) glow amber→red.
- **Dark mode is the design target**; light mode is fully supported by swapping
  the surface to `bg-card/80` and reducing glow opacity by ~40% (glows read as
  noise on light surfaces). Both themes validated, never an auto-invert.
- **Status palette (reserved, with icon + label, never color-alone)**:
  active/`emerald`, idle/`zinc`, paused/`amber`, degraded/`orange`, error/`red`.

Motion principles: *calm by default, kinetic on change.* Nothing loops
distractingly except the radar sweep (very low contrast) and the dashed flow on
**active** edges. Everything else animates only on data change and settles.

---

## A. Source Panel (left)

`GatherSources` — a scrollable list of `GatherSourceRow`, grouped by `kind`
with sticky sub-headers (`Webhooks`, `MCP`, `Schedules`, `APIs`, `Files`,
`Chat`, `Scrapers`, `SaaS`). Header shows counts: `active/total`.

Each **`GatherSourceRow`** (h-14, `rounded-xl`, glass):

- Left: `kind` icon in a tinted tile + a status dot (pulses when `active`).
- Middle: `name` (mono, truncate) over a micro-line: `{ratePerMin}/min · {latencyMs}ms · rel {Math.round(reliability*100)}%`.
- Right: a 24×8 **sparkline** of the source's per-minute rate (last 20 buckets),
  color = status. Below it, `errorCount` as a red pill when `> 0`.

**States**: `paused` → row at 55% opacity + a small ⏸ badge; `error` → red left
border (`border-l-2 border-red-500`) + last error tooltip; `degraded` → amber.

**Hover interactions** (row reveals a right-aligned action cluster, fade+slide
120ms):

- **Preview last payload** — hovercard (`Popover`, 320px) showing `lastPayloadPreview`
  pretty-printed (2 levels deep), with a "copy" button.
- **Inspect raw JSON** — opens the Event Inspector drawer (§11) pinned to this
  source's latest event, full payload in a virtualized JSON tree.
- **Retry connection** — sends `{t:'setSource', id, enabled:true}` after a
  disable/enable cycle; button shows a spinner until the next `source` frame for
  that id arrives (optimistic → reconciled).

**Click** a row → filters Zone B to that source (chip appears in B's filter bar)
and highlights the source's node/edges in Zone D.

Selection is single-select with `aria-selected`; keyboard: `↑/↓` move, `Enter`
select, `Space` toggle enable, `p` preview.

---

## B. Live Intake Stream (center) — the heart

`GatherStream`. A **virtualized, reverse-chronological** feed (newest at top)
backed by the `events` ring buffer. Use `@tanstack/react-virtual` — the buffer
can hold 500 rows and receive many/sec; never render all.

### Filter bar (sticky top of B)

One row: `Source ▾` · `Type ▾` · `Urgency ▾` (all / critical / alert / high
priority) · `Destination ▾` · a live search input (matches `type`,
`sourceName`, `payloadPreview`). Active filters render as removable chips.
Filters are applied **client-side** to the buffer AND sent as `subscribe.filters`
so the server can stop pushing irrelevant events (bandwidth). A `⏸ Pause` here
freezes the incoming feed (buffer keeps filling in the background up to the cap;
a "N new" pill appears to resume-and-jump-to-top).

### Event row (`GatherEventRow`, default height 56px)

- Left gutter (28px): the **arrival particle dock** + a vertical class rail
  (2px, colored by `klass`).
- `sourceName` (mono, xs, muted) · `type` (sm, medium).
- Center: `payloadPreview` (one line, truncate, `text-muted-foreground`).
- Right: `sizeBytes` (humanized) · confidence ring (tiny 14px radial) · a
  `routedTo` cluster of destination chips (agent/workflow/memory icons).
- Far right: relative time (`timeAgo`), monospace.

**Priority & flags**:

- `priority ≥ 80` → row gets `bg-amber-500/5` and the class rail glows
  (`shadow-[0_0_10px] shadow-amber-500/50`); `≥ 92` shifts to red.
- `flags.anomaly` → a pulsing ⚠ chip; `flags.duplicate` → a muted "dup" chip and
  the row renders at 60% opacity; `flags.replayed` → a dashed left border.

**Hover** → row expands (height auto, `layout` animation) to reveal: full one-
screen payload preview (up to 6 lines), the classifier breakdown
(`klass · confidence · relevance`), `targetRef` as a link (opens the run /
execution / doc), and a "Route manually ▾" menu. Only one row is expanded at a
time.

**Clustering**: consecutive events sharing `clusterKey` within a 10s window
collapse into a **group header** row: `"{type} ×{n}"` with a stacked-card look
and a chevron to expand the group inline. Clustering is computed client-side in
a `useMemo` over the visible slice so it stays cheap.

**Empty / loading**: skeleton rows shimmer on first connect; empty state (no
events yet) shows a centered radar glyph + "Listening for signals…".

### Flow behavior

New events **enter at the top**: the particle docks (§14), the row slides down
existing rows by its height (`layout` transition, 220ms `easeOut`). When the
buffer exceeds `MAX_EVENTS`, the oldest rows **fade out** (opacity→0 over 400ms)
before being dropped. When the user has scrolled away from the top, new events do
**not** auto-scroll; instead the "N new ↑" pill increments.

---

## C. Processing Layer (right)

`GatherPipeline` — a **vertical** stack of 7 `PipelineStageCard`s connected by an
animated conduit, in order: **Ingest → Clean → Parse → Enrich → Embed →
Classify → Route**. (On tablet it rotates to horizontal.)

Each **`PipelineStageCard`** (glass, `rounded-xl`, p-3):

- Header: stage `label` + `activeWorkers` as small worker dots (filled = busy).
- A **glowing progress/utilization bar**: width = `min(1, queueDepth / capacity)`,
  gradient blue→cyan; when `bottleneck`, the bar turns amber and a "bottleneck"
  chip appears with a soft pulse.
- Micro-stats row (mono, xs): `{throughputPerSec}/s · q{queueDepth} · {p50Ms}ms · err {(errorRate*100).toFixed(1)}%`.

**Conduit animation**: between cards, a 2px vertical line with a downward
`stroke-dash` flow whose **speed scales with throughput** (faster flow = more
events moving). A stage with `queueDepth > threshold` shows the conduit *above*
it thickening and a subtle back-pressure shimmer.

Clicking a stage opens a hovercard with its trailing throughput sparkline and the
last N errors for that stage (from the metrics stream).

---

## D. Intelligence Routing Map (bottom, full width)

`GatherRoutingMap` — a **React Flow** directed graph, `fitView`, non-editable
(pan/zoom only), height 320px.

- **Center node** (`kind:'core'`): "GATHER core" — the hub every source feeds and
  every destination draws from. Larger, blue glow, slow rotating ring.
- **Left**: source nodes (grouped/aggregated by kind if > 8 to avoid clutter —
  log what was aggregated). **Right**: destination nodes — Agents, Workflows,
  Knowledge Base, Memory Store, Analytics Engine, External APIs.
- **Edges** (`RoutingEdge`): custom edge component where
  `strokeWidth = clamp(1, 6, log2(volume))`, `stroke = classColor(klass)`, and an
  animated dash whose duration = `f(latencyMs)` (higher latency → slower). Edge
  hover → tooltip with `volume/min`, dominant `klass`, `latencyMs`.
- Node hover → highlight all incident edges, dim the rest to 15% (focus mode).
- Clicking a destination node cross-filters Zone B to events `routedTo` it.

Updates: on each `snapshot` (and incremental `event`s that change volumes), edge
widths/speeds tween to their new values over 500ms (`framer-motion`
`useSpring`), never snapping. Node positions are computed once with a simple
layered layout (sources column, core, destinations column) — **not** re-run per
frame (prevents jitter).

---

## 4b. Event Intelligence System

Every event carries the classifier output (computed server-side; the client only
renders it):

- **Semantic class** (`klass`) → the color rail + a class chip.
- **Priority** (0–100) → glow + urgent-sort.
- **Confidence** (0–1) → the radial ring on the row; < 0.5 renders the class chip
  with a dashed border to signal low certainty.
- **Relevance** (0–1) → shown in the expanded row; can be a filter threshold.
- **Anomaly / duplicate** flags → chips + row treatment (above).

The tag taxonomy (`critical · alert · transactional · analytical ·
informational · system`) is fixed and drives both color and the Urgency filter.
Tags are **display + filter only** on the client; assignment is a server concern.

---

## 5. Real-time behavior

- **Transport**: a single WebSocket per mounted page, wrapped in a
  `useGatherStream(workspaceId)` hook returning
  `{ snapshot, events, metrics, status, send, paused }`.
- **Reducer**: a `useReducer` over `ServerFrame`. `snapshot` replaces
  sources/stages/graph/metrics; `event` unshifts into a **capped ring buffer**;
  `metrics/source/stage` patch by id. State updates are **batched** with a 100ms
  `requestAnimationFrame` flush so a burst of 200 events/sec causes ≤ ~10
  renders/sec (backpressure on the render, not the socket).
- **Reconnect**: exponential backoff (0.5s → 8s, jitter), and on reconnect the
  first `snapshot` reconciles any drift. A connection chip in the command bar:
  `● LIVE` (emerald) / `◐ reconnecting` (amber, spinner) / `○ offline` (zinc).
- **No refresh**: all state is push-driven; the page never re-fetches on an
  interval except the server's own 5s reconciliation snapshot.
- **Pause/resume**: `pause` stops the *visual* feed (buffer still fills to cap in
  the background); `resume` flushes and scrolls to top. A separate **ingestion**
  pause (`⏸ pause ingestion`, in the ⚙ menu, confirm-guarded) sends a control
  frame that actually halts server-side intake — clearly distinguished from the
  view pause.
- **Replay mode**: a timeline scrubber (bottom of B, toggled from the command
  bar) sends `{t:'replay', from, to?, speed}`. While replaying, the feed shows a
  "REPLAY" banner, events carry `flags.replayed`, and live events are queued
  until replay ends. **Backfill** loads a historical window into the buffer
  without leaving live mode (older events appended below).

---

## 6. Interaction model

| Action | Trigger | Result |
|---|---|---|
| Inspect a source's live feed | click source row | B filters to that source; D highlights it |
| Drill into a payload | click event row → "Inspect" / hover "raw JSON" | Event Inspector drawer (right, 480px) with virtualized JSON tree, envelope, routing trace |
| Replay ingestion timeline | command bar → Replay → scrub | server `replay`; feed replays at chosen speed |
| Simulate ingestion | ⚙ → "Simulate event" (dev/allowed only) | posts a synthetic event to the server sim endpoint; it returns through the normal stream flagged `system` |
| Route an event manually | expanded row → "Route manually ▾" | `{t:'route', eventId, to}`; optimistic chip, reconciled on `ack` |
| Block / allow a source | source row → Space / toggle | `{t:'setSource', enabled}` |
| Define a filtering/routing rule | ⚙ → "Rules" → builder | `{t:'rule', rule}`; rules listed, togg=able, deletable |

The **Event Inspector drawer** is the deep-dive surface: tabs `Payload · Envelope
· Classification · Routing · Raw`. `Raw` is the redacted raw frame. Keyboard: `j/k`
move through events while the drawer is open, `Esc` closes.

---

## 7. AI interpretation panel

A collapsible right rail (or a card pinned above Zone D on tablet),
`GatherAIPanel`, that summarizes the *current* intake window. It is **advisory**
and clearly labeled as AI-generated.

- **Summary**: a 2–3 sentence natural-language digest of the last N minutes
  ("Mostly GitHub push events; one anomaly from the email source; memory writes
  up 3×.").
- **Detected patterns**: bulleted, each linking to the events that triggered it.
- **Anomalies**: the `flags.anomaly` events, grouped, with a "why" line.
- **Suggested automations**: e.g. "Route `issue.opened` → Triage workflow" with a
  one-click **Create rule** (opens the rule builder pre-filled — never auto-applies).
- **Insights**: trend callouts sourced from metrics.

Data source: a `GET /api/gather/insights?window=15m` (or a dedicated `insight`
WS frame). Each suggestion is a proposal requiring explicit confirmation — the
panel never mutates routing on its own.

---

## 8. Performance dashboard

A thin strip of 6 stat tiles between the command bar and the grid (or inside the
command bar on wide screens), driven by `metrics`:
`events/sec · ingest latency · process latency · queue depth · error rate ·
system load`. Each tile: label, mono value, and a 40px sparkline of its trailing
60 samples. `error rate > threshold` and `system load > 0.85` turn the tile
amber/red with an icon (status is never color-only).

---

## 9. UX / motion design

Implement with **Framer Motion**; keep durations short and easings consistent
(`easeOut` for entrances, `easeInOut` for tweens).

- **Stream entrance**: `layout` on the list; new row variant
  `{ initial:{opacity:0, y:-8}, animate:{opacity:1, y:0}, transition:{duration:.22} }`.
  Exit (buffer overflow) `{ opacity:0, transition:{duration:.4} }`.
- **Particle dock**: a `motion.span` that animates from the left gutter
  (`x:-16, scale:.4, opacity:0`) to docked (`x:0, scale:1, opacity:1`) over
  260ms, then the glow fades. Particles are pure CSS/transform — no physics
  engine. If you want denser ambient particles behind Zone B, use a single
  PixiJS canvas at low alpha (≤ 0.15) rendering ≤ 60 sprites; gate it behind
  `prefers-reduced-motion` and a perf check.
- **Edge flow (D)**: CSS `stroke-dasharray` + `@keyframes` with
  `animation-duration` bound to latency via inline style; only **active** edges
  animate.
- **Hover expansion**: `layout` height animation; blur inactive rows subtly
  (`filter: blur(1px) opacity(.7)`) when one row is expanded — "soft blur for
  inactive elements".
- **Timeline scrubbing**: the replay scrubber uses a `motion.div` thumb with
  spring; scrubbing emits throttled `replay` frames (≤ 10/s).
- **Kinetic scroll**: rely on native momentum; do not hijack. Respect
  `prefers-reduced-motion`: disable the radar sweep, particle docking, and edge
  dashes; keep instant state updates.

Loading skeletons, empty states, error states, and success (toast on rule
created / route acked) all reuse the app's existing components.

---

## 10. Component tree

```
GatherPage
├── GatherProvider                     (useGatherStream → context)
├── GatherCommandBar                   (title, workspace, pause, filters ⚙, LIVE chip)
├── GatherMetricsStrip                 (6 stat tiles + sparklines)
└── GatherGrid
    ├── GatherSources                  (Zone A)
    │   └── GatherSourceRow*           (hover: PayloadPopover, actions)
    ├── GatherStream                   (Zone B)
    │   ├── GatherFilterBar            (chips, search, view-pause)
    │   ├── VirtualList                (@tanstack/react-virtual)
    │   │   ├── GatherEventRow*        (expandable)
    │   │   └── GatherClusterRow*      (grouped)
    │   ├── NewEventsPill
    │   └── ReplayScrubber             (conditional)
    ├── GatherPipeline                 (Zone C)
    │   └── PipelineStageCard* ×7
    └── GatherRoutingMap               (Zone D, React Flow)
        ├── CoreNode / SourceNode* / DestinationNode*
        └── FlowEdge*                  (custom animated edge)
├── GatherAIPanel                      (collapsible rail)
└── EventInspectorDrawer               (portal, conditional)
```

State: one `GatherProvider` context exposes the reducer output + `send`. Zones
select only what they need (avoid prop-drilling the whole snapshot; memoize
selectors so a metrics tick doesn't re-render the source list).

---

## 11. Technical stack & dependencies to add

Existing app baseline: **Next.js (App Router) + React + TypeScript + TailwindCSS
v4 + Phosphor icons**; theming via `next-themes`; no chart lib today.

New dependencies required by this spec (all client-only, lazy-loaded):

| Dep | Use | Notes |
|---|---|---|
| `framer-motion` | all motion, layout animations | tree-shakeable; wrap module in a client boundary |
| `@tanstack/react-virtual` | virtualize the event stream | mandatory — the feed is unbounded |
| `reactflow` | Zone D routing graph | lazy-load; ~50KB gz. Non-interactive edit |
| `pixi.js` (optional) | ambient particle field behind B | **optional**; gated by reduced-motion + perf. If skipped, the CSS particle dock alone satisfies the "flowing signals" requirement |
| `d3-scale` (optional) | edge width/latency scales | can be replaced by small local `clamp`/`log2` helpers to avoid the dep |

Data layer: `@tanstack/react-query` is **not** needed for the live surface
(WebSocket + reducer own it); use it only for the one-shot `insights` and `rules`
REST calls if you prefer its caching. Lazy-load Zone D and the optional PixiJS
canvas with `next/dynamic({ ssr:false })` and Suspense so first paint is the
command bar + skeletons.

Performance budget: initial JS for `/dashboard/gather` ≤ 180KB gz excluding
React Flow/PixiJS (both dynamically imported). Maintain 60fps during a 200
events/sec burst via the rAF-batched reducer and virtualization.

---

## 12. Accessibility

- WCAG 2.1 AA: status never encoded by color alone (icon + text everywhere);
  contrast ≥ 4.5:1 for text on glass (test on both themes).
- Full keyboard path: sources (`↑↓`, `Enter`, `Space`, `p`), stream (`j/k`,
  `Enter` to expand, `Esc`), drawer, command bar. Visible focus rings.
- The stream is an ARIA live region set to `polite` **only when paused-review is
  off and rate is low**; at high rate switch to `off` and rely on the count pill
  (screen-reader spam guard).
- `prefers-reduced-motion` disables ambient/loop animations (see §9).
- React Flow canvas has a table fallback (the mobile `from→to` list) for AT.

---

## 13. Data readiness on the current backend (honesty map)

Per the platform's **no-mock rule**, every panel must show real data or an
explicit `à connecter` empty state — never fabricated numbers. Mapping each
GATHER data need to what exists today:

**Real now (can ship immediately):**

- **Sources** — derivable from existing entities: MCP servers
  (`listMcpServers` → status/tools), webhook & cron triggers
  (`listHooks`/`listSchedules`), and trigger runs (`listTriggerRuns`) give
  `ratePerMin`, `lastEventAt`, `errorCount`, reliability.
- **Live intake stream** — real events already exist as **`RunEvent`s** streamed
  over SSE (`streamRunEvents`) plus `TenantTriggerRun`s. These map cleanly to
  `GatherEvent` (source = trigger/agent, type = event type, ts, payloadPreview).
  This alone makes Zone B genuinely live today.
- **Routing map (partial)** — real edges exist: trigger → agent run →
  (workflow execution) → MCP tool calls. Nodes = agents, workflows, MCP servers.
  Volumes from run/event counts. Ship D with these real edges.
- **Performance metrics (partial)** — `events/sec`, `queue depth`,
  `error rate` are computable from runs/events; latencies from
  `startedAt/finishedAt`.

**Needs new backend instrumentation (render `à connecter` until then):**

- **Pipeline stages (Zone C)** — the platform does not run a
  clean→parse→enrich→**embed**→classify pipeline. Requires an ingestion service
  emitting per-stage metrics. Until built, show the 7-stage skeleton with an
  `à connecter` badge, not fake throughput.
- **Embeddings / vector store / relevance & semantic class** — no vector DB or
  classifier today. `klass`, `confidence`, `relevance`, `flags.anomaly/duplicate`
  require an enrichment service. Until then, omit those chips (don't invent
  scores).
- **AI interpretation panel** — needs the `insights` endpoint backed by a real
  summarizer over the event window.
- **True WebSocket transport** — today events come via **SSE** (`streamRunEvents`).
  Either add a `/api/gather/stream` WS gateway or adapt the hook to SSE first;
  the reducer/UI is transport-agnostic.

Recommended build order: **(1)** SSE-backed Zone B + Zone A from real
triggers/MCP → **(2)** real Zone D edges + metrics strip → **(3)** backend
ingestion pipeline to light up Zone C → **(4)** enrichment/embeddings to unlock
classification chips + AI panel. Ship 1–2 first; they are fully real.

---

## 14. Appendix — particle dock (reference implementation sketch)

```tsx
// One glowing particle that docks a newly-arrived event into its row.
function ArrivalParticle({ klass }: { klass: EventClass }) {
  return (
    <motion.span
      aria-hidden
      className={cn('block size-2 rounded-full', CLASS_GLOW[klass])}
      initial={{ x: -16, scale: 0.4, opacity: 0, filter: 'blur(2px)' }}
      animate={{ x: 0, scale: 1, opacity: 1, filter: 'blur(0px)' }}
      transition={{ duration: 0.26, ease: 'easeOut' }}
    />
  )
}
// CLASS_GLOW maps klass → `bg-cyan-400 shadow-[0_0_8px] shadow-cyan-400/70`, etc.
```

The same `klass → color` map drives the row rail, the particle, and the Zone D
edge color, so an event is visually traceable from arrival (B) to destination (D)
by a single consistent hue.
```
