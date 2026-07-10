import { prisma } from "../prisma";
import { logger } from "../logger";
import type { FlowDefinition, FlowStep, FlowTrigger } from "./flow-engine";
import { STARTER_CATALOG } from "./catalog";

/**
 * Activepieces → Arken import + normalizer.
 *
 * Activepieces flow templates are a linked list: a `trigger` whose `nextAction`
 * chains through action nodes (each bound to a "piece"). We flatten that chain
 * into Arken's `FlowDefinition` (a trigger + an ordered step array) so imported
 * templates run on the native flow engine. Pieces we implement natively map to
 * their engine key; everything else keeps its AP piece slug and runs through the
 * engine's agent bridge — so every imported template still runs.
 *
 * The importer is source-agnostic: give it a function that yields raw AP
 * templates (from the cloud API, a self-hosted `:8091` instance, or a file) and
 * it normalizes + upserts them. Until an AP source is available, the starter
 * catalog (catalog.ts) keeps the marketplace populated.
 */

/* ---------- AP shape (best-effort; AP versions vary) ---------- */

interface ApAction {
  name?: string;
  displayName?: string;
  type?: string; // PIECE | CODE | BRANCH | LOOP_ON_ITEMS | ROUTER
  settings?: {
    pieceName?: string;
    actionName?: string;
    input?: Record<string, unknown>;
    items?: unknown;
    conditions?: unknown;
  };
  nextAction?: ApAction;
  // Branch sub-chains (field names vary across AP versions).
  onSuccessAction?: ApAction;
  onFailureAction?: ApAction;
  onSuccessBranch?: ApAction;
  onFailureBranch?: ApAction;
  // Loop body.
  firstLoopAction?: ApAction;
}

interface ApTemplate {
  id?: string;
  name?: string;
  description?: string;
  tags?: string[];
  template?: { trigger?: ApAction & { settings?: { pieceName?: string; triggerName?: string; input?: Record<string, unknown> } } };
}

/** "@activepieces/piece-google-sheets" → "google-sheets"; passthrough otherwise. */
function shortPiece(pieceName: string | undefined): string {
  if (!pieceName) return "unknown";
  return pieceName.replace(/^@activepieces\/piece-/, "").replace(/^@[^/]+\//, "");
}

/** Map an AP action node to a native piece key where we have one. */
function pieceForAction(action: ApAction): string {
  switch (action.type) {
    case "CODE":
      return "transform";
    case "BRANCH":
    case "ROUTER":
      return "branch";
    case "LOOP_ON_ITEMS":
      return "loop";
    default:
      return shortPiece(action.settings?.pieceName);
  }
}

/**
 * Auth'd apps whose generic `custom_api_call` action maps cleanly onto the
 * native `http` piece with a `connection:` token — so an imported flow that
 * hits, e.g., GitHub's REST API runs natively (no Activepieces at runtime).
 * `baseUrl` resolves the relative endpoint AP stores.
 */
const NATIVE_HTTP_PROVIDERS: Record<string, { baseUrl: string; connection: string }> = {
  github: { baseUrl: "https://api.github.com", connection: "github" },
  slack: { baseUrl: "https://slack.com/api", connection: "slack" },
};

/** Convert an AP custom_api_call input into native `http` piece inputs. */
function nativeHttpInputs(
  provider: { baseUrl: string; connection: string },
  input: Record<string, unknown>
): Record<string, unknown> {
  const raw = String(input.url ?? input.endpoint ?? "");
  const url = /^https?:\/\//i.test(raw)
    ? raw
    : `${provider.baseUrl}${raw.startsWith("/") || raw === "" ? "" : "/"}${raw}`;
  const out: Record<string, unknown> = {
    url,
    method: String(input.method ?? "GET").toUpperCase(),
    connection: provider.connection,
  };
  if (input.body !== undefined) out.body = input.body;
  if (input.headers && typeof input.headers === "object") out.headers = input.headers;
  return out;
}

/** Best-effort extraction of the first branch condition into engine inputs. */
function branchInputs(action: ApAction): Record<string, unknown> {
  const groups = action.settings?.conditions;
  const first = Array.isArray(groups) ? (Array.isArray(groups[0]) ? groups[0][0] : groups[0]) : undefined;
  const c = first && typeof first === "object" ? (first as Record<string, unknown>) : {};
  return {
    first: c.firstValue ?? "",
    operator: typeof c.operator === "string" ? c.operator.toLowerCase() : "equals",
    second: c.secondValue ?? "",
  };
}

/** One AP action node → an Arken step (recursing into branch/loop sub-chains). */
function actionToStep(node: ApAction, index: number): FlowStep {
  const piece = pieceForAction(node);
  const id = node.name || `step_${index + 1}`;

  // A generic REST call on an auth'd app → native http + connection (no AP).
  const provider = NATIVE_HTTP_PROVIDERS[piece];
  if (provider && node.settings?.actionName === "custom_api_call") {
    return {
      id,
      name: node.displayName,
      piece: "http",
      inputs: nativeHttpInputs(provider, node.settings?.input ?? {}),
    };
  }

  const step: FlowStep = {
    id,
    name: node.displayName,
    piece,
    action: node.settings?.actionName,
    inputs: node.settings?.input ?? {},
  };
  if (piece === "branch") {
    step.inputs = branchInputs(node);
    step.branches = {
      whenTrue: walkChain(node.onSuccessAction ?? node.onSuccessBranch),
      whenFalse: walkChain(node.onFailureAction ?? node.onFailureBranch),
    };
  } else if (piece === "loop") {
    step.inputs = { items: node.settings?.input?.items ?? node.settings?.items ?? [] };
    step.loop = walkChain(node.firstLoopAction);
  }
  return step;
}

/** Flatten an AP `nextAction` chain (recursing into branch/loop bodies). */
function walkChain(start: ApAction | undefined): FlowStep[] {
  const steps: FlowStep[] = [];
  let node = start;
  let i = 0;
  while (node && i < 200) {
    steps.push(actionToStep(node, i));
    node = node.nextAction;
    i++;
  }
  return steps;
}

function apTriggerToArken(trigger: ApTemplate["template"]): FlowTrigger {
  const t = trigger?.trigger;
  const piece = shortPiece(t?.settings?.pieceName);
  const isCron = piece.includes("schedule") || t?.settings?.triggerName?.includes("cron");
  return {
    type: isCron ? "cron" : "webhook",
    piece,
    settings: t?.settings?.input ?? {},
  };
}

/** Normalize one AP template into an Arken flow definition + catalog metadata. */
export function normalizeApTemplate(ap: ApTemplate): {
  externalId: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  tags: string[];
  definition: FlowDefinition;
  raw: ApTemplate;
} {
  const steps = walkChain(ap.template?.trigger?.nextAction);
  return {
    externalId: `ap:${ap.id ?? ap.name ?? Math.abs(hash(JSON.stringify(ap)))}`,
    name: ap.name ?? "Untitled",
    description: ap.description ?? "",
    category: ap.tags?.[0] ?? "Imported",
    icon: "🧩",
    tags: ap.tags ?? [],
    definition: { trigger: apTriggerToArken(ap.template), steps },
    raw: ap,
  };
}

/** Stable non-crypto hash for a fallback externalId (avoids Math.random). */
function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

/* ---------- upsert ---------- */

interface NormalizedTemplate {
  externalId: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  tags: string[];
  definition: FlowDefinition;
  raw?: unknown;
}

async function upsertTemplate(t: NormalizedTemplate): Promise<void> {
  await prisma.marketplaceTemplate.upsert({
    where: { externalId: t.externalId },
    create: {
      externalId: t.externalId,
      name: t.name,
      description: t.description,
      category: t.category,
      tags: t.tags,
      icon: t.icon,
      definition: t.definition as object,
      raw: (t.raw as object) ?? undefined,
    },
    update: {
      name: t.name,
      description: t.description,
      category: t.category,
      tags: t.tags,
      icon: t.icon,
      definition: t.definition as object,
    },
  });
}

/** Idempotently seed the bundled starter catalog. Returns rows written. */
export async function seedStarterCatalog(): Promise<number> {
  for (const t of STARTER_CATALOG) {
    await upsertTemplate({ ...t, raw: undefined });
  }
  return STARTER_CATALOG.length;
}

/**
 * Import the full Activepieces catalog once. `fetchTemplates` yields raw AP
 * templates from whatever source is reachable (cloud API with a key, a
 * self-hosted `:8091` instance, or a file export). Normalizes + upserts each;
 * returns the count. Runtime execution never calls Activepieces afterwards.
 */
export async function importFromActivepieces(
  fetchTemplates: () => Promise<ApTemplate[]>,
): Promise<number> {
  let count = 0;
  const templates = await fetchTemplates();
  for (const ap of templates) {
    try {
      await upsertTemplate(normalizeApTemplate(ap));
      count++;
    } catch (err) {
      logger.warn({ err, id: ap.id }, "failed to import AP template");
    }
  }
  logger.info({ count }, "imported Activepieces templates");
  return count;
}

/**
 * Fetches AP flow templates from a reachable source — the cloud/community API
 * with an API key, or a self-hosted instance (`baseUrl`, e.g. http://localhost:8091).
 * Cursor-paginated; capped by `max`.
 */
async function fetchActivepiecesTemplates(opts: {
  apiKey?: string;
  baseUrl?: string;
  max?: number;
}): Promise<ApTemplate[]> {
  const base = (opts.baseUrl ?? "https://www.activepieces.com").replace(/\/$/, "");
  const max = opts.max ?? 1000;
  const out: ApTemplate[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 100 && out.length < max; i++) {
    const url = new URL(`${base}/api/v1/flow-templates`);
    url.searchParams.set("limit", "50");
    if (cursor) url.searchParams.set("cursor", cursor);
    const res = await fetch(url.toString(), {
      headers: opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {},
    });
    if (!res.ok) throw new Error(`Activepieces flow-templates responded ${res.status}`);
    const body = (await res.json()) as { data?: ApTemplate[]; next?: string | null };
    const page = body.data ?? [];
    out.push(...page);
    if (!body.next || page.length === 0) break;
    cursor = body.next;
  }
  return out;
}

/** One-shot: fetch the full AP catalog and upsert it as native templates. */
export async function importActivepieces(opts: {
  apiKey?: string;
  baseUrl?: string;
  max?: number;
}): Promise<number> {
  return importFromActivepieces(() => fetchActivepiecesTemplates(opts));
}
