# Changelog

All notable changes to Arken are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/); the project uses semantic
versioning.

## [Unreleased] — marketplace, replay, flow builder, conditional workflows, GATHER routing

The flow engine is now fully round-trip — **install → build/edit → run → replay
→ share publicly** — multi-agent workflows support **conditional steps**, the
Office routes intake **by meaning**, and the run queue **survives restarts**. All
UI reuses the existing shadcn / Tailwind-v4 kit.

### Added
- **Workflows Marketplace** — a native 13-piece flow engine (http / transform /
  condition / delay / log / agent / branch / loop / filter / text / math / json /
  date) with `{{trigger.*}}` / `{{steps.*}}` interpolation and an agent-bridge
  fallback; runs entirely on Arken (no Activepieces dependency at runtime). Ships
  a 30-template catalog across 11 categories.
- **Visual flow builder** — create a flow from scratch (`/dashboard/flows/new`),
  edit installed flows, add / remove / reorder steps, and edit nested
  **branch / loop lanes**, with live JSON validation. Uninstall with confirm.
- **Run Replay** (`/dashboard/runs/[id]/replay`) — paced playback of a run's
  immutable events with play / pause / restart / speed / scrub and live
  token + cost accumulators.
- **Public shareable replay** — token-gated, auth-free `/replay/[token]` with a
  scrubbed payload, dynamic OG image, and copy-link toast.
- **Conditional workflow steps** — a step can carry a predicate (previous-output
  or input × 6 operators); a false predicate skips the step and carries
  `{{previous.output}}` through. Per-step "Only run if…" builder in the editor.
- **GATHER semantic routing** — `POST /api/gather/classify` assigns an 8-class
  semantic category + 0–100 priority to intake events; a "Semantic routing"
  strip on the Office surfaces where the intake is flowing.
- RBAC (`requireRole`), org + audit log with CSV export, SSO scaffolding
  (WorkOS), cross-entity search, `/api/health` (Postgres + Redis), and
  retry-from-failed-step for workflow executions.

### Changed
- **Durable run queue (BullMQ + Redis)** — QUEUED jobs persist and restart on
  boot; `reconcile()` fails orphaned RUNNING runs cleanly after a restart.
- **Model pricing moved to the database** — unknown models fall back to a
  margined default instead of silently costing $0.
- Resolved all 40 `react-hooks` lint errors across 28 files (effect fetches use
  cancel flags, client-only values use `useSyncExternalStore`, no `Date.now()`
  during render); the frontend `lint` gate now passes.

### Fixed
- **Retry × conditional steps** — `{{previous.output}}` is now rebuilt
  positionally on resume/retry, so a conditionally-skipped middle step no longer
  makes later steps run/skip differently than the original run.
- Profile edits are no longer clobbered by an avatar upload; cockpit/runs polls
  drop stale responses after a workspace/filter switch; replay tolerates
  unparseable timestamps; `math` modulo-by-zero guarded.

### Security
- Public replay redacts + caps the free-text `RUN_PROGRESS.message` and exposes
  the raw share token only to ADMIN+ (members see shared/not-shared).
- Flow-definition validation hardened (nested-array checks, global step-id
  uniqueness, depth + total-step caps); SSRF guard on the `http` piece (blocks
  loopback / private / link-local incl. cloud metadata); prototype-path reads
  blocked; share-token mint made an atomic conditional update.

### Known gaps / follow-ups
- Activepieces full-catalog import is last-mile ready but needs an AP API key.
- GATHER "Route" dispatch (auto-routing classified events to agents/workflows)
  and embeddings-based classification are the next increments — the interfaces
  are shaped for them.
