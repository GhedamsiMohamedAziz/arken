# Arken Design System

The written contract for every screen in `frontend/src/app`. It codifies the system that
already ships — extracted during the 2026-07-08 design review (blind critic 6/10 → 8/10).
New code follows this file; changes to this file are design decisions, review them as such.

**Stack:** Next.js 16 · Tailwind v4 · shadcn (`src/components/ui`) · Geist + Geist Mono ·
Phosphor icons. The kit is the design language — never introduce a second one.

---

## 1. Tokens & color

- **Semantic tokens only.** `bg-card`, `text-muted-foreground`, `border`, `bg-muted`,
  `text-destructive`, `ring-ring`… Raw `zinc-*` utilities and hex literals are defects
  (the review swept them all; don't reintroduce). One sanctioned exception: deliberate
  third-party brand colors (e.g. Slack `#4A154B` on the Integrations provider tile).
- **Accent semantics** (separate from the blue primary, applied consistently):
  - `red-500` family — failure/danger only (`FAILED`, over-capacity, destructive).
  - `amber-500` family — warning / at-limit (e.g. seats **exactly at** capacity is amber;
    red is reserved for *over*). A warning fact styled neutral is a copy lie.
  - `emerald-500` family — success (Alert `variant="success"`, succeeded badges).
  - `blue-500` family — live/real-time (LiveDot, running states) and the brand primary.
- **Dark mode is token-driven.** Style through tokens; add `dark:` variants only on the
  accent families (`text-red-600 dark:text-red-400` pattern). Never fork layouts per theme.

## 2. Typography & figures

- **Page header** (every page): `<h1 className="text-2xl font-semibold tracking-tight">`
  plus a muted subtitle `<p className="text-muted-foreground mt-1 text-sm">` that states
  the screen's one job (Overview = digest, Cockpit = real-time, Gather = intake).
- **Figures are mono:** every numeric value (costs, tokens, rates, counts) renders
  `font-mono tabular-nums`. A proportional-font number in a table is a defect.
- **Micro-labels:** `text-[11px] font-medium tracking-wide uppercase text-muted-foreground`
  with an inline `size-3.5` icon — see `StatTile` on `dashboard/page.tsx`. No icon-in-tile
  decoration on stat cards.
- Sentence case everywhere; status chips may be uppercase only inside `StatusBadge`.

## 3. Layout

- Page shell: `<Reveal className="space-y-6">` with `data-reveal` on each top-level block.
  Entrance animation is the only sanctioned motion; keep it.
- **Panel** pattern (monitoring surfaces): `bg-card/60 ring-foreground/10 rounded-2xl p-4
  ring-1 backdrop-blur-sm` with an uppercase muted header row (see cockpit/gather/overview).
- **Hierarchy over mosaics:** max 4 hero KPIs per screen; everything else demotes to a
  compact inline strip (`InlineStat` in cockpit). Eight equal tiles = nothing wins = defect.
- **Grids: always declare the base.** `grid grid-cols-1 gap-4 lg:grid-cols-3` — never
  `grid gap-4 lg:grid-cols-3`. A baseless responsive grid auto-sizes its implicit track to
  item min-content and blows past narrow viewports (25 instances fixed in review; the
  overflow sweep below catches regressions).
- Wide content (tables, code) scrolls inside its own container; **no route may exceed
  390 px** of horizontal scroll (verified: 16/16 routes at exactly 390/390).

## 4. Shared components — never re-implement

| Component | File | Contract |
|---|---|---|
| `EmptyCta` | `src/components/empty-cta.tsx` | Every empty state: icon tile + heading + helper + optional `action` (pass Buttons without `mt-*`). `size="panel"` inside Panels, `size="card"` for full-card empties. Bare "No items found." text is a defect. |
| `StatusBadge` | `src/components/status-badge.tsx` | All workspace/run/execution/approval statuses. Special labels live here (`Awaiting approval`, `Timed out`). Never hand-roll a status chip or a second color map. |
| `Alert` | `src/components/ui/alert.tsx` | `variant="destructive"` (+ `WarningCircleIcon`) for errors; `variant="success"` (+ `CheckCircleIcon weight="fill"`) for confirmations. No hand-rolled emerald/red boxes. |
| `PasswordInput` | `src/components/password-input.tsx` | The only password field. Its toggle is keyboard-focusable with a ≥36 px hit area — keep it that way. |
| Formatters | `src/components/status-badge.tsx`, `src/lib/cron.ts` | `formatRelative` / `formatCost` / `formatTokens` / `formatDuration` / `describeCron`. One time-language per product ("3h ago"), not per page. |

## 5. Interaction-state contract (every data surface)

1. **Loading:** `Skeleton` blocks shaped like the final layout. Never blank, never
   spinner-only, never all-off form controls that "flip on" (render skeletons until data).
2. **Empty:** `EmptyCta` with a real next action. **Filtered-empty is a different state**:
   name the filter ("No failed runs") + a ghost *Clear filter* button — never show the
   first-run CTA when a filter merely has zero hits.
3. **Error:** `Alert variant="destructive"` + a *Try again* affordance when the surface is
   otherwise unusable. Errors never leave skeletons running underneath. No silent `catch`.
4. **Pending:** disable only the acted-on entity (`pending?.endsWith(id)`), never the whole
   page. Buttons swap their icon for `CircleNotchIcon animate-spin` while in flight.
5. **Destructive actions:** always an `AlertDialog` naming the item and consequence; the
   confirm button is `bg-destructive text-destructive-foreground hover:bg-destructive/90`
   (never `text-white`); dialog stays open with a spinner during the async call.
6. **Dialogs on failure keep the user's input** — inline destructive Alert inside the
   dialog; never close-and-toast-elsewhere.
7. **Recovery over dead ends:** terminal runs get *Rerun*, terminal executions get
   *Run again*, failures link back to the thing that can fix them.
8. **Freshness:** detail pages poll while non-terminal (2s); lists poll (~5s) while any
   visible row is non-terminal, and stop when all terminal.

## 6. Accessibility floor

- Every form control has an associated label (`htmlFor`/`id`) or `aria-label`
  (Selects included — the trigger takes `id`/`aria-label` directly).
- Icon-only buttons always carry `aria-label`.
- **Clickable rows:** keep the row `onClick`, add either a real `Link` in the primary cell
  (`stopPropagation` on it) or `role="link"` + `tabIndex={0}` + Enter/Space handler —
  plus `focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`.
- Disclosures: `aria-expanded` + `aria-controls`/`id`. Live streams: `role="log"`
  `aria-live="polite"`. Hover-revealed controls must also be `focus-within`-visible and
  persistently visible below `sm:` (touch has no hover).
- Touch targets trend to 44 px; `icon-sm` (28 px) is for dense desktop tables only.

## 7. Copy voice

- **Customer language, never internals.** Canonical map: MCP → "tool server(s)";
  Activepieces → "Automation engine" (vendor name only inside the bring-your-own dialog);
  Trigger.dev → "the scheduler"/"automation runs"; container/volume/Docker →
  "workspace" / "isolated, sandboxed environment"; no env vars, endpoints, or `localhost`
  defaults in customer-visible copy.
- **Enums are never rendered raw.** Local label maps: `PLANNER→Planner… CUSTOM→Custom`,
  `anthropic→Anthropic`, `SINGLE→single agent`, `WORKFLOW_STEP→workflow step`.
- Errors say what happened and how to recover — no apologies, no jargon, no status-code
  dumps. Empty states are warm and directive. One job per section; if deleting 30% of the
  copy improves it, keep deleting.

## 8. Brand

- Logo: lightning bolt in a `rounded-lg` blue gradient tile + "Arken" wordmark.
- **The pixel-art Agent Office is the signature visual IP.** It leads the Gather page
  (above the KPI tiles) and anchors the login panel (sprite tiles with role labels,
  `image-rendering: pixelated`, `rounded-xl bg-white/10 ring-white/15` tiles). Reuse the
  real sprites from `/public/opencode-office/person*/`; never substitute generic art.
- Auth marketing panel: blue gradient, white text ≥ `white/75`, product-true feature
  bullets (never invented claims).

## 9. Review gates (run before shipping UI changes)

```bash
npx tsc --noEmit                                   # types
# customer-facing jargon sweep — must return nothing:
grep -rnE "MCP server|Trigger\.dev|OpenCode|Docker|localhost:[0-9]|STRIPE_" src/app | grep -v "\.test\."
# baseless responsive grids — must return nothing (see §3):
#   className has (sm|md|lg|xl):grid-cols-* but no unprefixed grid-cols-*
# 390px overflow sweep: scratchpad/overflow-verify.cjs pattern (scrollWidth === clientWidth on every route)
```
