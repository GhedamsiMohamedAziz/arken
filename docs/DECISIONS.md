# Arken Decision Triage

This document is the consolidated output of the 2026-07-08 per-page design review of the Arken dashboard: every open product/design decision found across the app, each with a concrete recommendation, an effort estimate (S/M/L), and a slot on the roadmap (now, Phase A–D, or drop). Decisions are grouped by when they should be made — "Decide now" items first, then per-phase sections, then items we recommend explicitly dropping so they stop reappearing in reviews. For each line, the team should either **accept** the recommendation as-is, **override** it with a different call, or **defer** it to a later phase — the goal is that no question here stays silently open.

---

## Decide now (10)

Cheap, demo-visible, or contract-setting decisions to lock in this week.

| Decision | Recommendation | Effort | Screen |
|---|---|---|---|
| Run history capped at 10 with no view-all | Link to /dashboard/runs pre-filtered by workspaceId; don't paginate in place | S | /dashboard/workspaces/[id] |
| Auto-expand running/failed steps in execution view? | Yes — auto-expand running and failed steps, never override user-touched expand state | S | /dashboard/workflows/executions/[id] |
| Nav says Integrations, route says /mcp, entities say tool servers | Standardize on "Integrations": rename route (redirect /mcp), confine MCP/tool-server terms to API/docs | S | /dashboard/mcp |
| Do date filters scope the plan-usage meters? | No — meters stay current-billing-period, labeled "renews {date}"; date filter anchors to breakdown only | S | /dashboard/costs |
| Where does Enterprise tier surface in billing? | Quiet "Enterprise — contact sales" outline button (mailto/sales link), shown to all lower tiers | S | /dashboard/costs |
| Support channel is founder's personal email | Replace aziz@ mailto with support@ alias on the Arken domain immediately; no in-app chat | S | /dashboard/help |
| Anti-enumeration stance on password reset | Pin neutral "if an account exists" copy client-side on any 2xx, independent of server message | S | /forgot-password |
| Auto-login after password reset? | No — manual re-sign-in with polished success state; reset should invalidate all sessions | S | /reset-password |
| Overview / Cockpit / Gather three-job split — confirm? | Confirm as settled; every new feature must declare which job it serves before getting a screen | S | global |
| Demo/seed data for fresh tenants | Extend seed.ts into one-command demo-tenant provisioner for sales; EmptyCta kit is first-run for real tenants | M | global |

<details><summary>Rationale</summary>

- **View-all runs link** — The runs API already accepts workspaceId plus cursor pagination, so this is a frontend-only link plus reading a query param. It respects the three-jobs split (workspace detail is cockpit-adjacent, /dashboard/runs is the archive), and a dead-end history list reads as unfinished in current customer demos.
- **Auto-expand steps** — Live execution progress is the core demo moment for a product selling agent pipelines, and a collapsed failing step hides exactly what a prospect needs to see. The page already has per-step expand state, so this is a small state-machine tweak with no API change.
- **Integrations naming** — The settled design principle says customer-facing copy never leaks infra terms, and "MCP" in the URL bar is visible in every demo. The page title is already "Integrations"; the route and entity copy just haven't caught up. Phase C's MCP discovery work stays an implementation detail under the same label.
- **Meters vs date filter** — The meters answer "am I about to hit my cap?", which only makes sense against the live billing period the backend enforces; retro-scoping them to arbitrary dates would make quota enforcement look wrong. Copy/layout clarification that removes a confusion customers will hit in demos.
- **Enterprise contact-sales** — Enterprise is already modeled correctly in plans.ts (selfServe: false); the only gap is a frontend affordance, and the highest-value tier must have a visible path while actively demoing. A link, not a flow, matches how Enterprise closes (sales-led) and costs an afternoon.
- **Support alias** — The help page currently exposes a founder's personal email on a different domain to customers being demoed today — unprofessional and against the no-vendor-leak principle in spirit. A support@ alias is a copy change plus DNS and scales fine until Phase C/D volume justifies ticketing.
- **Anti-enumeration copy pin** — The backend already returns the neutral message correctly; the remaining work is a defensive copy pin so a future server change cannot start leaking account existence through the UI. A few lines, and a security-reviewing enterprise prospect will probe exactly this.
- **Manual re-sign-in** — Reset should invalidate all existing sessions, and issuing a fresh session from an emailed one-time token weakens that guarantee for a B2B product heading toward Enterprise/SSO buyers. The decisive move is polishing the confirmation copy, not adding a token path.
- **Three-surface split** — The digest/real-time/intake separation was deliberately settled this session and maps onto how team buyers evaluate the product in demos. Reopening it would churn navigation right when the sellable-beta push needs stable IA; Phase D's semantic Gather builds on this split.
- **Demo/seed data** — Empty Overview/Cockpit/Gather screens kill the pitch, and a seeded demo tenant fixes that this week without polluting real tenants with fake data. EmptyCta is already a settled kit component, so real onboarding is copy work; an interactive tour can wait for Phase A onboarding.

</details>

---

## Phase A — Sellable beta (15)

Trust, onboarding, and consistency work that must land before real paying customers churn through it.

| Decision | Recommendation | Effort | Screen |
|---|---|---|---|
| What does the workspace list row surface? | Add agent count + active-runs count to rows; keep cost on detail page and /costs only | M | /dashboard/workspaces |
| Mobile pattern for dashboard tables | Standardize horizontal scroll (overflow-x-auto wrapper) as the shared-kit rule for all tables | S | /dashboard/workspaces (kit-wide) |
| Workspace scoping state is per-page | Persist selection in URL param + localStorage via shared hook; no global chrome yet (see Phase B) | S | /dashboard/agents |
| Filtering model for the runs list | Add workspace filter next to status; move both into URL params; defer agent/date filters | S | /dashboard/runs |
| Freshness contract for list views | Standardize Runs' conditional 5s polling + manual refresh across Runs, Workflows, Approvals; SSE stays on detail/Cockpit | S | /dashboard/runs (+Workflows, Approvals) |
| Default tab on run detail | Status-dependent: Event timeline while non-terminal, Output once terminal | S | /dashboard/runs/[id] |
| Should rejection capture a reason? | Yes — nullable decisionReason column, optional reason in reject dialog, threaded into execution failure message | M | /dashboard/approvals |
| Approval routing and scope | Keep ADMIN/OWNER-only rights as enforced; add workspaceId filter dropdown; defer per-workspace routing to D | M | /dashboard/approvals |
| Catalog scaling for 720+ apps | Category-first browse with server-hit search/filters (endpoint already supports it); Load-more within filtered sets | S | /dashboard/mcp |
| No resend for pending invitations | Build resend: one endpoint re-sending the email and refreshing expiry, Resend button next to Revoke | M | /dashboard/team |
| Owner deletes account — what happens to org/billing? | Block self-deletion for last OWNER; require ownership transfer or org deletion (cancels Stripe) first | M | /dashboard/settings |
| Should email change require verification? | Yes — stage new email, apply only after confirmation link clicked at the new address | M | /dashboard/profile |
| Should invitees see team/inviter before committing a password? | Yes — public token-inspection endpoint; render "Join {team} — invited by {name}" on signup card | M | /signup |
| Email verification at signup? | Add in Phase A: instant dashboard access, but block agent runs (metered spend) until verified | M | /signup |
| Two status vocabularies (trigger vs platform runs) | Keep backend enums separate; unify presentation through shared StatusBadge with one casing/color map | S | /dashboard/admin/triggers |

<details><summary>Rationale</summary>

- **Workspace row contents** — Agent count and running-runs answer the list's job ("which workspace is alive, which do I open") and make the table feel active in demos. Cost belongs to the metering surfaces per the three-jobs principle; duplicating spend in a nav table invites inconsistency with the gateway's metered truth.
- **Mobile table pattern** — The buyer operates agents from a desktop; mobile is a read-only glance case, so a scroll container is honest and cheap. Making it a kit-level rule prevents each page inventing its own mobile pattern.
- **Persisted workspace selection** — Losing your workspace selection on every navigation is friction a prospect notices in a 20-minute demo, and the fix is frontend-only. URL-backed selection also makes screens shareable/linkable, which run-history links and Cockpit deep-links want anyway.
- **Runs filters in URL** — The backend list endpoint already accepts workspaceId + status, so this is pure frontend wiring, and shareable filtered URLs are what teams paste into Slack when debugging together. Agent/date filters have no demand signal yet.
- **List freshness contract** — Runs already does conditional polling that goes quiet when everything is terminal — the right cost/freshness tradeoff for digest-style lists; real-time belongs to Cockpit. Making Workflows and Approvals match is copy-paste of an existing hook, and consistency is a stated kit principle.
- **Status-dependent default tab** — Status and the TERMINAL set are loaded before the Tabs render, so this is a one-line conditional. It matches the two real jobs of the page (watch live vs. inspect result) and makes demos of finished runs land on the payoff screen.
- **Rejection reason** — Today rejectApproval() takes no reason and executions fail with a generic message, useless to the operator debugging why. Approvals are a governance feature teams buy Team/Enterprise for; a reason field is table stakes. One column plus one endpoint parameter.
- **Approval scope** — Role enforcement already exists server-side, so the real gap is list ergonomics — Approval already stores workspaceId, making the filter trivial. Fine-grained approver routing is Enterprise governance that belongs with Phase D's SSO/audit work.
- **Catalog browse** — catalog.service.ts already does all filtering server-side and returns totals, so this is purely frontend wiring. Category-first matches how people shop an app catalog and makes 720+ a selling point instead of a scrolling chore.
- **Invitation resend** — Invitations and email are explicitly Phase A scope, and "the invite went to spam" is the most common onboarding failure — forcing revoke-then-reinvite in front of a prospect looks broken. The email pipeline already exists, so this is one endpoint reusing the send path.
- **Last-owner deletion guard** — Verified in user.service.ts:deleteAccount — no owner guard exists today, so an owner deleting their account orphans the tenant, its members, and any active Stripe subscription: a billing and liability bug for a paid product. Must exist before real paying customers churn through it.
- **Email-change verification** — Email is the unique sign-in identity and the key invitations/seat checks dedupe on; a typo silently locks the user out and a hijacked session can silently take over the account. The email service and one-time-token pattern already exist.
- **Invite inspection at signup** — The invite email already discloses team and inviter, so surfacing it pre-password leaks nothing new while making the accept flow feel trustworthy — a live demo moment right now. Also catches expired/revoked tokens before the user types a password.
- **Signup email verification** — Every Free signup carries a $5 monthly LLM spend entitlement, so unverified throwaway accounts are a direct abuse vector against the gateway. Soft-gating preserves the demo-friendly instant dashboard while closing the hole; the token pattern already exists.
- **Status vocabulary** — A backend taxonomy merge buys nothing and risks breaking stored data and API consumers, while the settled principle is that every screen follows the shared kit. The page already ad-hoc lowercases statuses at render — that normalization belongs in StatusBadge once.

</details>

---

## Phase B — Reliability (20)

Correctness landmines, security hardening, and consistency refactors that ride the durable-queue / model-catalog work.

| Decision | Recommendation | Effort | Screen |
|---|---|---|---|
| One-run-at-a-time: product rule or UI accident? | UI accident — rework detail page to show active-runs list and allow launching up to plan cap (1/3/10/∞) | M | /dashboard/workspaces/[id] |
| Model is a free-text input — who owns the list? | Curated Select fed by the existing ModelPricing catalog; platform owns list; fix default-model inconsistency now | M | /dashboard/workspaces/[id] |
| Org-level agent templates or all-workspaces view? | Add "All workspaces" view (one endpoint tweak + workspace column); do not build shared templates | M | /dashboard/agents |
| What happens when Arken ships improved template prompts? | "Reset to default" backed by templateKey; never auto-overwrite customer edits; skip full versioning | M | /dashboard/agents |
| Rerun: linked run (lineage) or fresh unrelated one? | Linked — nullable rerunOfRunId on Run, passed from rerun action, "Rerun of…" chip on detail | M | /dashboard/runs/[id] |
| Retry whole execution or resume from failed step? | Add "Retry from failed step" reusing existing resume machinery; keep "Run again" as fresh-execution option | M | /dashboard/workflows/executions/[id] |
| Approval history silently truncates at 100 | Paginate — offset/cursor on GET /api/approvals, 25-per-page pager; no archival system | M | /dashboard/approvals |
| Cron runs in server-local time — timezone model? | IANA timezone column on TriggerSchedule (default UTC), TZ picker, evaluate and display in that zone | M | /dashboard/automations |
| No edit affordance for hooks/schedules | Rows open an edit dialog; widen existing PATCH endpoints beyond `enabled`; reuse create dialog as form | M | /dashboard/automations |
| Recent activity feed: paginate, cap, or per-hook history? | Keep server cap as global feed; add hookId/scheduleId query param for per-source delivery history; skip pagination | M | /dashboard/automations |
| Should workspace become a global switcher? | Yes — single topbar switcher, persisted (URL + localStorage); remove per-page selectors (builds on Phase A hook) | M | /dashboard/mcp (+Automations, app-wide) |
| Cost breakdown scaling with months of groupBy=agent history | Cap server-side at top 50 by spend + "Other" rollup + total; default From/To to billing period | M | /dashboard/costs |
| When does the team table need search/pagination? | Client-side name/email filter at ~15+ members; skip pagination until Enterprise tenants exist | S | /dashboard/team |
| Should Profile and Settings merge? | Yes — single Account area at /dashboard/settings with Profile/Security/Notifications tabs; redirect /profile | S | /dashboard/settings |
| Where do org-level settings live? | Keep /settings personal; add "Organization" tab on /dashboard/team — billing contacts in B, SSO/2FA panels in D | M | /dashboard/settings |
| Session model: token in localStorage indefinitely? | No — httpOnly cookie, bounded lifetime (7d, 30d with remember-me), refresh path; must precede Phase D security review | M | /login |
| Are price edits retroactive? | Confirm forward-only (costs snapshot into CostLog at call time); add effective-dated pricing rows in model-catalog work | M | /dashboard/admin/models |
| Onboarding a third LLM provider? | Keep hardcoded two-provider union; make provider a catalog-driven enum with adapter registration in model-catalog work | M | /dashboard/admin/models |
| Admin filters require pasting raw UUIDs | Accept ID-paste for now; add searchable tenant/workspace select backed by small admin lookup endpoint | M | /dashboard/admin/triggers |
| Should the admin ops feed live-poll? | Yes — reuse the dashboard's 30s interval polling (paused when drawer open) plus "last updated" timestamp | S | /dashboard/admin/triggers |

<details><summary>Rationale</summary>

- **Concurrency per plan cap** — The backend already sells concurrency as a plan differentiator (maxConcurrentRuns 1/3/10/unlimited) — Pro pays for 3 concurrent runs and the UI silently refunds that value. Webhooks/cron and the automation engine already create overlap the page cannot represent; slot with Phase B's durable queue.
- **Curated model Select** — pricing.ts bills unknown models at the margin fallback (the most expensive known model's rate), so a typo in free text silently charges top-tier pricing — a support ticket and churn risk. Catalog and rates already exist server-side; Phase B already reserves the model-catalog slot. Also fix the frontend default inconsistency (claude-sonnet-5 vs claude-sonnet-4-6) now.
- **All-workspaces agent view** — A cross-workspace read view solves the real pain for the cost of one endpoint parameter, while shared templates would be a new inheritance/sync subsystem no roadmap phase covers. Workspace scoping also matches the isolation story the product sells.
- **Reset to default** — Templates live in code, so the shipped default is always available server-side — reset is one endpoint, not a versioning subsystem. Silently updating prompts under a customer would change agent behavior mid-subscription, a trust-killer for a product pitching predictable metered runs.
- **Rerun lineage** — Today the frontend just calls createRun with the old input, so lineage is silently lost — bad for teams comparing attempts and for the Phase D audit/replay story. One nullable column plus one param, slotting naturally into the durable-queue move.
- **Retry from failed step** — The approval-pause feature already built resume (completed steps skipped, previous output rechained), so failed-step retry is one endpoint, not a new subsystem. It directly saves metered LLM spend on multi-step pipelines — the product's core economic promise.
- **Approvals pagination** — Decided approvals are the audit trail teams pay for, so silently dropping row 101 is worse than a pager, but no tenant hits this in a demo. The list endpoint already has a validated query schema; archiving is a subsystem the roadmap never asks for.
- **Schedule timezones** — cronMatches() currently reads date.getHours() in server-local time, so schedules silently shift whenever the deployment region changes — a correctness landmine, exactly what Phase B "reliable" exists to fix. Per-schedule TZ beats workspace/user timezone because a schedule has one owner intent and teams span zones.
- **Hook/schedule editing** — Delete-and-recreate is not viable for hooks because deletion rotates the hook token, breaking every external system pointed at the webhook URL. PATCH routes, validation schemas, and sync plumbing already exist — this is widening one endpoint plus frontend reuse.
- **Per-hook delivery history** — The endpoint is already capped server-side, so "uncapped" is only a frontend impression; a bounded feed matches the Overview-digest principle. Per-source history is what users actually debug with ("did my GitHub hook fire?"), and it's one query param on an existing route.
- **Global workspace switcher** — Workspace is the tenant's real scoping axis (entitlements cap maxWorkspaces per plan), and duplicated page-local selectors will drift as more workspace-scoped surfaces ship in B/C. Cross-cutting frontend refactor, not a demo blocker.
- **Cost breakdown cap** — Grouped-by-agent rows are bounded by agent count, so a spend-ranked top-N answers the actual question (where is money going) better than pages of long-tail rows. One query tweak on the existing summary endpoint; nothing breaks at demo-scale volumes today.
- **Team table filter** — Plan entitlements cap self-serve tenants at 100 seats, and a 100-row client-rendered table with instant filtering outperforms pagination for the "find this person" job. Pagination complexity is only justified at Enterprise scale — Phase D's problem.
- **Merge Profile + Settings** — Identity, password, notification prefs, and deletion are all one job — "manage my account" — and splitting them across two nav items forces guessing. Both pages already use the shared kit, so it's a frontend reshuffle that frees a nav slot.
- **Org settings location** — A team page already exists and Phase A RBAC gives it OWNER/ADMIN gating for free, so no new nav surface is needed. SSO and audit are Phase D entitlements — building their settings UI earlier means dead controls. Billing contacts are the only near-term need.
- **Cookie sessions** — An indefinite bearer token in localStorage is XSS-exfiltrable and unrevocable, untenable for a multi-tenant platform that meters spend and faces Phase D enterprise security review. Auth-middleware and login-flow tweak, not a new subsystem.
- **Forward-only pricing** — Verified in code: metering.ts persists costUsd per call and cost.service.ts aggregates stored values, so the "silent rewrite" premise doesn't hold today; the only gap is auditability of when a rate changed. Priced-from dates belong in the Phase B model catalog.
- **Third provider** — pricing.ts currently coerces any unknown provider to openai, so a third provider needs adapter code regardless — a config knob alone would silently misroute. An ollama adapter already exists in backend/src/llm as the template.
- **Admin typeahead** — Internal ops surface used by a handful of platform admins, never blocks demos or sales. No admin tenant-list endpoint exists today, so typeahead is a backend addition that belongs with Phase B ops hardening, behind RBAC and invitations.
- **Admin feed polling** — The dashboard already polls via setInterval, so this reuses an established pattern; a monitoring feed that looks live but is stale will cause a missed incident. Frontend-only change against the existing endpoint.

</details>

---

## Phase C — Deep integrations & workflow editing (8)

Everything that needs the workflow editor or the integrations unification to be worth building.

| Decision | Recommendation | Effort | Screen |
|---|---|---|---|
| Workflows page: stacked cards or list + detail split? | Keep stacked cards through B; split into list + per-workflow detail with the Phase C editor | M | /dashboard/workflows |
| Steps bind to agent types — ever bind concrete agents? | Keep type-binding as default; add optional per-step agent/model override (nullable agentId) inside the editor | M | /dashboard/workflows |
| Workflow immutability: intentional or gap? | Intentional for now (delete already blocked once executions exist); surface rule in copy; edit-as-new-version in C | S | /dashboard/workflows |
| Where do approvers get paged beyond in-app polling? | Email already ships via Resend (verify RESEND_API_KEY in prod); add Slack option with Phase C native integrations | M | /dashboard/approvals |
| Where are workflow-owned triggers managed? | Don't merge pages — add a "Triggers" section on workflow detail reading the same API filtered by workflowId | M | /dashboard/automations (+workflow detail) |
| Tool Servers vs App Connectors both offer GitHub/Slack/Google | Merge into one Integrations catalog with a capability facet in Phase C; guidance banner per tab until then | L | /dashboard/mcp |
| Deep-link to embedded Activepieces UI or native credential forms? | Native credential forms in the Arken detail sheet (API key/basic/custom) via existing AP connections wrapper | M | /dashboard/mcp |
| Where will real documentation live? | In-product FAQ through A–B; external docs site in Phase C when integrations create real setup content | M | /dashboard/help |

<details><summary>Rationale</summary>

- **Workflows page split** — A per-workflow detail page only earns its existence once it hosts editing and versions, which the roadmap places in Phase C — splitting earlier adds navigation depth for orgs with a handful of workflows. The split also needs a workflowId filter on the executions endpoint, so bundle the backend tweak with the C work.
- **Per-step agent override** — Type-binding plus ensureAgentForType is what makes workflows portable across workspaces and demo-friendly, so it should remain the default. Concrete binding is a real Team/Enterprise ask (pinning a tuned Custom agent) but needs the editor UI to be usable.
- **Workflow immutability** — The hard part is already decided in code: history is never orphaned because delete is refused (409) once executions exist; the only gap is users discovering this via an error instead of upfront copy. Editing without versioning would corrupt the meaning of past executions.
- **Approver paging** — The premise is stale: email paging exists in notification.service.ts today (in-app + Resend fan-out to every ADMIN/OWNER); it only degrades to log-only when the Resend key is missing. Slack should ride Phase C's native integration work rather than spawning a separate notification subsystem.
- **Workflow-owned triggers** — TriggerHook/TriggerSchedule already carry workflowId, so this is a contextual view of existing data, not a data-model change. Merging nav would collapse two distinct jobs (automation operations vs pipeline authoring), violating the distinct-jobs principle.
- **Catalog merge** — Customers do not care that GitHub exists twice for infrastructure reasons — duplicate entries erode trust in exactly the integrations story the product sells, and "never leak infra terms" is settled. Phase C already covers MCP discovery and native GitHub/Gmail, so unification rides that work.
- **Native credential forms** — Deep-linking into the embedded Activepieces UI exposes vendor branding, directly violating the no-vendor-leak principle on a screen prospects see. The backend already wraps AP connections and AP exposes auth-prop metadata for dynamic forms; demo with OAuth connectors until then.
- **Docs site** — Nothing in sellable-beta scope needs long-form docs, and an external site maintained now would rot while the product churns. Phase C's deep-integration work is the natural forcing function: connector setup guides, workflow editing, and MCP discovery all need linkable, searchable pages.

</details>

---

## Phase D — Enterprise (4)

Governance and scale features that only matter once Enterprise (SSO/audit/VPC) deals are live.

| Decision | Recommendation | Effort | Screen |
|---|---|---|---|
| Does the workspace list need pagination/search at org size? | Bounded-forever for self-serve (max 25 workspaces); add client-side name filter with Enterprise work; never paginate | S | /dashboard/workspaces |
| Will workspace ownership transfer ever exist? | Keep delete-on-removal (disclosed in confirm dialog) through A–C; build transfer in D for enterprise offboarding | M | /dashboard/team |
| Org-global roles or per-workspace roles? | Roles stay org-global; per-workspace roles only if a signed Enterprise deal demands it, landing with SSO/audit | L | /dashboard/team |
| SSO/OAuth for team sign-in? | Yes — Phase D SAML/OIDC gated to the Enterprise entitlement only; no earlier Google/GitHub social login | L | /login |

<details><summary>Rationale</summary>

- **Workspace list scale** — plans.ts caps maxWorkspaces at 1/5/25 for self-serve tiers, so every such tenant fits on one screen. Only Enterprise is unlimited, and that segment arrives in Phase D — the right moment for a cheap client-side search box.
- **Ownership transfer** — For beta-scale teams, workspaces are cheap and reproducible, so deletion is acceptable and honest as long as the copy says so — which it already does (team/page.tsx:413). Transfer only becomes a deal requirement for enterprise offboarding and audit expectations; it's a model tweak plus an endpoint.
- **Org-global roles** — The Prisma model, Phase A RBAC enforcement, and entitlement flags are all built around a single org-level Role enum — per-workspace roles would be a new authorization subsystem nothing on the roadmap requires. Team-plan tenants cap at 100 seats and 25 workspaces, well within three global roles.
- **SSO** — billing/plans.ts already models sso as Enterprise-only and the roadmap slots SSO/audit/VPC into Phase D — the only trap is inventing a second, earlier OAuth subsystem. Password-plus-invitations is a perfectly sellable sign-in story for Free/Pro/Team, and an empty "or continue with" row would look unfinished in demos.

</details>

---

## Recommend dropping (12)

Questions to close permanently so they stop consuming review cycles. Accepting these means "never build it, stop asking".

| Decision | Recommendation | Effort | Screen |
|---|---|---|---|
| Template selection in the create-workspace flow? | No — keep auto-provisioning the fixed template set, owned by Arken in code | S | /dashboard/workspaces |
| Should inline-created agents be ephemeral or promoted? | No — keep them first-class and persistent; the audit model already forbids deleting agents with run history | S | /dashboard/workspaces/[id] |
| User-defined agent roles/colors? | No — commit to the closed AgentType enum; CUSTOM plus free-form name covers any invented role | S | /dashboard/agents |
| Infinite scroll / virtualization for high-volume tables? | No — keep cursor Load-more everywhere; filters and sensible date defaults (24h on admin triggers) solve volume | S | /dashboard/runs, /dashboard/admin/triggers |
| Row-level Cancel/Rerun in the runs list? | No — rows are full-row links; keep destructive-ish actions detail-page-only | S | /dashboard/runs |
| Confirmation dialog on Cancel? | No — instant cancel is the product-wide contract; every second of a runaway agent costs metered spend | S | /dashboard/runs/[id] |
| Token streaming in the execution view? | No — link each in-progress step to its run detail page, which already streams over SSE | S | /dashboard/workflows/executions/[id] |
| Split billing into Plan vs Usage pages? | No — one Billing & Usage surface; invoices/payment methods stay in the Stripe-hosted portal | S | /dashboard/costs |
| A viewer for other members' profiles? | No — Arken is a work tool, not a social product; the team roster already covers cross-member needs | S | /dashboard/profile |
| FAQ content in a CMS/data source? | No — keep the hard-coded array; content migrates to the Phase C docs site instead | S | /dashboard/help |
| Separate onboarding step for org-less signups? | No — already resolved: omitting the org field auto-creates a personal tenant; mark resolved, not deferred | S | /signup |
| Hard delete for models? | No — disable is the intended terminal state; add a "hide disabled" filter and explanatory copy | S | /dashboard/admin/models |

<details><summary>Rationale</summary>

- **No template picker** — Auto-provisioning is the fastest time-to-value for a demo: a new workspace is immediately runnable, exactly what a sellable beta needs. A picker adds a decision point for zero revenue benefit; per-workspace curation is already possible after create via the Agents page.
- **No ephemeral agents** — agent.service.ts already forbids deleting any agent with run history for traceability, so the platform is structurally committed to persistence — an ephemeral tier would fight the audit model Enterprise buyers will demand. A "quick" agent that produced a good run is exactly the one someone wants to reuse.
- **No user-defined taxonomy** — AgentType is a Prisma enum wired through templates, workflow steps, badge styling, and the run pipeline — opening it up means migrating a type system for a cosmetic win. The typed roles are part of Arken's opinionated pitch, and Custom means no capability is blocked.
- **No virtualization** — The cursor API is already the correct shape for any future pagination UI, so nothing is locked in. At self-serve scale nobody scrolls thousands of rows — they filter; volume is a data-scoping problem, not a DOM-rendering problem. On admin triggers, a default 24-hour date window solves the real issue.
- **No row-level actions** — Rows are full-row links (role=link, onClick navigation), so embedded buttons create click-target conflicts and accidental-cancel risk. Cancel/rerun decisions warrant seeing the run's context first, exactly one click away.
- **No cancel confirmation** — Cancel is cheap to recover from (Rerun reuses the same input) and every second of a runaway agent costs metered LLM spend — the spend-cap product should make stopping the fastest action in the app. A confirm dialog on a real-time control contradicts the Cockpit job.
- **No execution-view streaming** — Every step already has a real runId, and the run detail page is the designated real-time surface with SSE replay built — a second streaming pipeline would violate the Overview/Cockpit separation and add infra for no new capability.
- **No billing split** — The Manage billing button already opens the Stripe Customer Portal, which handles invoices, payment methods, and cancellation for free — native UI duplicates that at ongoing maintenance cost. No roadmap phase allocates effort to billing UI beyond what exists.
- **No profile viewer** — The buyer is a team running agents; the only cross-member surface that matters is the team roster, which already shows name/email/role/avatar. A viewer route would add RBAC/privacy questions with zero roadmap payoff.
- **No FAQ CMS** — FAQ edits are rare, benefit from code review, and deploys are cheap; a content data source is a new subsystem the roadmap doesn't cover, and the docs-site decision already supersedes it.
- **No onboarding wizard** — registerUser already guarantees every user lands in a tenant at creation (user.service.ts:84-89), so there is no org-less state to design for. A post-signup wizard would add a step before the aha moment with no functional gain; the tenant name is renameable later.
- **No model delete** — CostLog rows and historical analytics reference model names, so deletion would orphan billing history metered at the gateway chokepoint — an in-use guard would effectively block every delete anyway. Disable already removes the model from selection, the only real operational need.

</details>

---

*How this was produced: 70 open decisions were extracted during the 2026-07-08 per-page design review of every Arken dashboard screen, each verified against the backend code, triaged with a recommendation, effort estimate, and roadmap slot, then deduplicated and consolidated into this document.*
