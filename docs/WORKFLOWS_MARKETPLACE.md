# Workflows Marketplace — Plan

**Goal:** A new `/dashboard/marketplace` ("Workflows Marketplace") page that presents
a catalog of Activepieces-style automation templates and lets a user turn any
template into a **native Arken automation that runs 100% on Arken — with no
dependency on Activepieces at runtime.**

## Why native, not Activepieces

Activepieces flows are node graphs (a trigger + action steps, each bound to a
"piece"/connector). Arken's execution model is different: a **trigger**
(`TriggerHook` webhook or `TriggerSchedule` cron) drives an **Agent** or a
**Workflow**, which takes actions through Arken's connectors (MCP). So a template
is *translated* into Arken primitives rather than executed on an AP engine.

An installed template therefore produces:
- a **Trigger** (`TriggerHook` for event templates, `TriggerSchedule` for scheduled ones), plus
- an **Agent** (or Workflow) whose generated system/task prompt encodes the
  template's steps, executed with Arken's connectors.

The Activepieces instance (`:8091`) and its cloud API are **not** called at
runtime. The catalog ships **bundled** in the repo, so the marketplace works
offline and is fully independent.

## Scope (v1)

### Data — bundled catalog
`backend/src/marketplace/templates.ts` (or `.json`): a curated set of templates,
each: `id, name, description, category, tags[], icon (emoji), triggerType
(WEBHOOK|CRON|GMAIL|SLACK|GITHUB…), agentType, blueprint (ordered human-readable
steps), promptTemplate, defaultCron?`. Categorised (Sales, Marketing,
Engineering/IT, Productivity, Support…).

### Backend
- `GET  /api/marketplace/templates` — list (+ `?category=`, `?q=` search). Public catalog (auth required).
- `GET  /api/marketplace/templates/:id` — one template.
- `POST /api/marketplace/templates/:id/install` — body `{ workspaceId }` →
  creates an Agent (generated prompt from `promptTemplate`) + a `TriggerHook`
  (event) or `TriggerSchedule` (cron) wired to it, in that workspace. Returns
  the created automation. `requireRole(ADMIN)`.

### Frontend
- `frontend/src/app/dashboard/marketplace/page.tsx` — gallery of template cards,
  category filter chips + search, "Use template" dialog (choose workspace →
  install → toast + deep-link to the created automation). Reuses existing
  shadcn card/badge/dialog/select components (no new design language).
- Sidebar nav item under **Build** → "Marketplace".
- `marketplaceApi` in `lib/platform-api.ts`.

## Chosen scope (decided)
1. **Catalog source** — **Import the full Activepieces catalog once** into Arken
   (fetch cloud/`:8091` when reachable → normalize → snapshot in Arken's DB),
   then serve/run entirely off the snapshot. Independent at runtime.
2. **Execution** — **Full native flow engine**: a node-graph runtime in Arken
   that executes a flow's trigger + steps verbatim, with data passing between
   steps, so imported flows run step-by-step on Arken (no AP at runtime).

## Build phases (this is a multi-step initiative)
- **P1 — Native flow engine (foundation).** Schema `Flow` / `FlowRun` /
  `MarketplaceTemplate`; `flow-engine.ts` executing trigger + ordered steps with
  `{{trigger.*}}` / `{{steps.<id>.*}}` interpolation; a core **piece registry**
  (`http`, `transform`, `condition`, `delay`, `log`, and an `agent` bridge that
  delegates AI/complex steps to an Arken agent). Unit-tested.
- **P2 — Catalog import.** Fetch AP flow-templates → normalize AP's
  `trigger + actions(pieces)` graph into Arken's flow definition → upsert into
  `MarketplaceTemplate`. Pieces without a native implementation map to the
  `agent` bridge (graceful degradation) so every template still runs.
- **P3 — Marketplace UI + install.** `/dashboard/marketplace` gallery from the
  imported catalog; "Use template" instantiates a native `Flow` (+ its trigger)
  in a workspace; a flow-run view. Sidebar nav + `marketplaceApi`.
- **P4 — Coverage & polish.** Grow the native piece set; per-step run trace;
  conditional branches/loops; 390px sweep; demo seed.

## Verification (v1)
- tsc (backend + frontend) clean; unit test for the install→primitives mapping.
- Live: install a template into the demo workspace → confirm the Agent +
  Trigger are created and correctly wired; the created webhook accepts a signed
  delivery (reuses C1); 390px overflow sweep on the marketplace page; demo
  re-seeded pristine afterwards.
