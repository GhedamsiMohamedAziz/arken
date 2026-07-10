/**
 * Native Arken flow engine.
 *
 * Executes a flow definition (a trigger + an ordered list of steps) with data
 * passing between steps, so imported Activepieces templates run step-by-step on
 * Arken with no dependency on Activepieces at runtime. Each step invokes a
 * "piece" from the registry; a step whose piece has no native implementation
 * falls back to the `agent` bridge (an Arken agent performs it), so every
 * template still runs — coverage improves as native pieces are added.
 *
 * Steps read prior data through `{{trigger.*}}` and `{{steps.<id>.*}}`
 * references, resolved against the run context before the piece executes.
 *
 * All side-effecting capabilities (network, agent execution, clock, logging)
 * are injected via `deps`, so the engine is deterministic and unit-testable.
 */

export interface FlowTrigger {
  /** "webhook" | "cron" | "manual" | an AP piece trigger name. */
  type: string;
  piece?: string;
  settings?: Record<string, unknown>;
}

export interface FlowStep {
  /** Unique within the flow; referenced by later steps as steps.<id>. */
  id: string;
  name?: string;
  /** Native piece key ("http" | "transform" | "condition" | "delay" | "log" |
   *  "agent" | "branch" | "loop") or an AP piece slug (falls back to the agent
   *  bridge). */
  piece: string;
  action?: string;
  inputs?: Record<string, unknown>;
  /** piece:"branch" — sub-steps run when the condition (in inputs) is true/false. */
  branches?: { whenTrue?: FlowStep[]; whenFalse?: FlowStep[] };
  /** piece:"loop" — sub-steps run once per item in `inputs.items`
   *  ({{item}}/{{index}} in scope each iteration). */
  loop?: FlowStep[];
}

export interface FlowDefinition {
  trigger: FlowTrigger;
  steps: FlowStep[];
}

export type StepStatus = "SUCCEEDED" | "FAILED" | "SKIPPED";

export interface StepResult {
  id: string;
  piece: string;
  status: StepStatus;
  output?: unknown;
  error?: string;
  /** Nested results for branch/loop steps. */
  children?: StepResult[];
}

export interface FlowRunResult {
  status: "SUCCEEDED" | "FAILED";
  steps: StepResult[];
  output?: unknown;
  error?: string;
}

export interface FlowContext {
  trigger: unknown;
  steps: Record<string, unknown>;
  /** Present inside a loop iteration ({{item}} / {{index}}). */
  item?: unknown;
  index?: number;
}

export interface FlowEngineDeps {
  fetch?: typeof fetch;
  /** Runs an Arken agent for `agent` steps and unimplemented pieces. */
  runAgent?: (input: { agentId?: string; task: string; maxRounds?: number; ctx: FlowContext }) => Promise<unknown>;
  log?: (message: string) => void;
}

interface ResolvedDeps {
  fetch: typeof fetch;
  runAgent: (input: { agentId?: string; task: string; maxRounds?: number; ctx: FlowContext }) => Promise<unknown>;
  log: (message: string) => void;
}

function resolveDeps(deps: FlowEngineDeps): ResolvedDeps {
  return {
    fetch: deps.fetch ?? fetch,
    runAgent:
      deps.runAgent ??
      (async () => {
        throw new Error("This step needs an agent, but no agent runner is configured.");
      }),
    log: deps.log ?? (() => undefined),
  };
}

/* ---------- interpolation ---------- */

function resolvePath(ctx: FlowContext, path: string): unknown {
  let cur: unknown = ctx;
  for (const part of path.split(".")) {
    if (cur && typeof cur === "object") cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

const FULL_REF = /^\{\{\s*([^}]+?)\s*\}\}$/;
const INLINE_REF = /\{\{\s*([^}]+?)\s*\}\}/g;

/** Resolves {{trigger.*}} / {{steps.<id>.*}} refs recursively. A string that is
 *  exactly one reference keeps the referenced value's type (object, number…);
 *  a reference embedded in text is stringified in place. */
export function interpolate(value: unknown, ctx: FlowContext): unknown {
  if (typeof value === "string") {
    const full = value.match(FULL_REF);
    if (full) return resolvePath(ctx, full[1].trim());
    return value.replace(INLINE_REF, (_, p: string) => {
      const r = resolvePath(ctx, p.trim());
      if (r === undefined || r === null) return "";
      return typeof r === "object" ? JSON.stringify(r) : String(r);
    });
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, ctx));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolate(v, ctx);
    return out;
  }
  return value;
}

/* ---------- pieces ---------- */

function evalCondition(first: unknown, operator: string, second: unknown): boolean {
  switch (operator) {
    case "equals":
      return String(first) === String(second);
    case "not_equals":
      return String(first) !== String(second);
    case "contains":
      return String(first).includes(String(second));
    case "greater_than":
      return Number(first) > Number(second);
    case "less_than":
      return Number(first) < Number(second);
    case "is_empty":
      return first === undefined || first === null || first === "";
    case "is_not_empty":
      return !(first === undefined || first === null || first === "");
    default:
      return Boolean(first);
  }
}

/** Reads a dot-path (e.g. "amount" or "customer.tier") from a plain value. */
function getIn(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    // Block prototype-chain walks (read-only, but avoids leaking builtins).
    if (part === "__proto__" || part === "constructor" || part === "prototype") return undefined;
    if (cur && typeof cur === "object") cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

// Runtime bounds for the `http` piece. URLs are admin-authored but the *values*
// interpolated into them (and the redirects a remote server returns) are not, so
// every hop is re-validated and the whole call is time-boxed.
const HTTP_TIMEOUT_MS = 30_000;
const HTTP_MAX_REDIRECTS = 5;
// A `loop` runs its body once per element of `items`, which is trigger-controlled;
// cap the fan-out so one webhook payload can't spawn a million agent runs.
const MAX_LOOP_ITERATIONS = 1000;

/** Blocks the private/loopback/link-local/metadata IPv4 ranges (checks first two octets). */
function assertSafeV4(a: number, b: number): void {
  if (
    a === 0 ||
    a === 127 ||
    a === 10 ||
    (a === 169 && b === 254) || // link-local incl. cloud metadata 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  ) {
    throw new Error("http step: blocked private/loopback address");
  }
}

/**
 * SSRF guard for the `http` piece (defense-in-depth). Flows are ADMIN-authored,
 * but URLs are runtime-interpolated from trigger/step data, so block the obvious
 * internal targets — loopback, private ranges, link-local (incl. cloud metadata
 * 169.254.169.254), IPv4-mapped IPv6 forms, and internal-only hostnames. Called
 * on the initial URL AND on every redirect hop (see `safeFetch`). Not a full
 * DNS-rebinding defence; pair with network egress controls for that.
 */
function assertSafeHttpUrl(raw: string): void {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("http step: invalid url");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("http step: only http(s) urls are allowed");
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host === "metadata.google.internal"
  ) {
    throw new Error("http step: blocked internal host");
  }
  // Plain IPv4 literal (URL normalizes decimal/octal/hex forms to dotted-quad).
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    assertSafeV4(Number(v4[1]), Number(v4[2]));
    return;
  }
  // IPv6 literal — including the IPv4-mapped forms that bypass a naive check.
  if (host.includes(":")) {
    if (host === "::" || host === "::1") {
      throw new Error("http step: blocked private/loopback address");
    }
    // IPv4-mapped, dotted tail: ::ffff:169.254.169.254
    const mappedV4 = host.match(/:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (mappedV4) {
      assertSafeV4(Number(mappedV4[1]), Number(mappedV4[2]));
      return;
    }
    // IPv4-mapped, hex tail: ::ffff:a9fe:a9fe  (= 169.254.169.254)
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      assertSafeV4((hi >> 8) & 255, hi & 255);
      return;
    }
    // Link-local fe80::/10 (fe80–febf) and unique-local fc00::/7 (fc/fd).
    if (/^fe[89ab]/i.test(host) || /^f[cd]/i.test(host)) {
      throw new Error("http step: blocked private/loopback address");
    }
  }
}

/**
 * Fetch that re-validates every redirect hop against the SSRF guard and
 * time-boxes the whole call. Without this, a public URL that 302s to
 * 169.254.169.254 would reach cloud metadata because the guard only saw the
 * first (safe) URL. Manual redirect handling mirrors fetch's method/body rules
 * for 301/302/303 so ordinary redirects still behave.
 */
async function safeFetch(
  startUrl: string,
  init: RequestInit,
  fetchFn: ResolvedDeps["fetch"],
): Promise<Response> {
  let url = startUrl;
  let current: RequestInit = init;
  for (let hop = 0; hop <= HTTP_MAX_REDIRECTS; hop++) {
    assertSafeHttpUrl(url);
    const res = await fetchFn(url, {
      ...current,
      redirect: "manual",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    url = new URL(location, url).toString();
    // 303 (and 301/302 on an unsafe method) downgrade to a bodyless GET.
    const method = String(current.method ?? "GET").toUpperCase();
    if (res.status === 303 || (res.status < 303 && method !== "GET" && method !== "HEAD")) {
      current = { ...current, method: "GET", body: undefined };
    }
  }
  throw new Error("http step: too many redirects");
}

type PieceHandler = (
  inputs: Record<string, unknown>,
  ctx: FlowContext,
  deps: ResolvedDeps,
) => Promise<{ output: unknown; stop?: boolean }>;

const PIECES: Record<string, PieceHandler> = {
  // Pure data mapping: emit the (already-interpolated) `value`, or all inputs.
  transform: async (inputs) => ({ output: "value" in inputs ? inputs.value : inputs }),

  log: async (inputs, _ctx, deps) => {
    const message = String(inputs.message ?? "");
    deps.log(message);
    return { output: { message } };
  },

  // A real scheduler honors the delay; the synchronous engine records intent.
  delay: async (inputs) => ({ output: { delayedMs: Number(inputs.ms ?? 0) } }),

  // Gate: when the condition is false, downstream steps are skipped.
  condition: async (inputs) => {
    const ok = evalCondition(inputs.first, String(inputs.operator ?? "equals"), inputs.second);
    return { output: { result: ok }, stop: !ok };
  },

  // Keep array items matching a condition on an optional dot-path `field`.
  filter: async (inputs) => {
    const items = Array.isArray(inputs.items) ? inputs.items : [];
    const op = String(inputs.operator ?? "is_not_empty");
    const field = inputs.field ? String(inputs.field) : undefined;
    const kept = items.filter((item) =>
      evalCondition(field ? getIn(item, field) : item, op, inputs.value),
    );
    return { output: kept };
  },

  // String helper: uppercase | lowercase | trim | replace | concat | length.
  text: async (inputs) => {
    const op = String(inputs.operation ?? "concat");
    const text = String(inputs.text ?? "");
    switch (op) {
      case "uppercase":
        return { output: text.toUpperCase() };
      case "lowercase":
        return { output: text.toLowerCase() };
      case "trim":
        return { output: text.trim() };
      case "length":
        return { output: text.length };
      case "replace":
        return { output: text.split(String(inputs.find ?? "")).join(String(inputs.replace ?? "")) };
      case "concat":
        return {
          output: (Array.isArray(inputs.parts) ? inputs.parts : [text])
            .map((p) => String(p))
            .join(String(inputs.separator ?? "")),
        };
      default:
        return { output: text };
    }
  },

  // Arithmetic helper on two numbers.
  math: async (inputs) => {
    const a = Number(inputs.a);
    const b = Number(inputs.b);
    const op = String(inputs.operation ?? "add");
    let result: number;
    switch (op) {
      case "subtract":
        result = a - b;
        break;
      case "multiply":
        result = a * b;
        break;
      case "divide":
        result = b === 0 ? NaN : a / b;
        break;
      case "modulo":
        result = b === 0 ? NaN : a % b;
        break;
      default:
        result = a + b;
    }
    return { output: { result } };
  },

  // JSON helper: parse a string, stringify a value, or get a nested path.
  json: async (inputs) => {
    const op = String(inputs.operation ?? "stringify");
    switch (op) {
      case "parse":
        try {
          return { output: JSON.parse(String(inputs.value ?? "")) };
        } catch {
          throw new Error("json parse: value is not valid JSON");
        }
      case "get":
        return { output: getIn(inputs.value, String(inputs.path ?? "")) };
      default:
        return { output: JSON.stringify(inputs.value ?? null) };
    }
  },

  // Date helper: current time, format an ISO date, or add/subtract time.
  date: async (inputs) => {
    const op = String(inputs.operation ?? "now");
    if (op === "now") return { output: new Date().toISOString() };
    const base = new Date(String(inputs.value ?? ""));
    if (Number.isNaN(base.getTime())) throw new Error("date: invalid date value");
    if (op === "add") {
      const amount = Number(inputs.amount ?? 0);
      const unit = String(inputs.unit ?? "days");
      const ms = unit === "hours" ? 3_600_000 : unit === "minutes" ? 60_000 : 86_400_000;
      return { output: new Date(base.getTime() + amount * ms).toISOString() };
    }
    // format
    return {
      output: new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeZone: inputs.timeZone ? String(inputs.timeZone) : "UTC",
      }).format(base),
    };
  },

  http: async (inputs, _ctx, deps) => {
    const url = String(inputs.url ?? "");
    if (!url) throw new Error("http step requires a url");
    assertSafeHttpUrl(url);
    const method = String(inputs.method ?? "GET").toUpperCase();
    const headers = (inputs.headers as Record<string, string> | undefined) ?? {};
    const hasBody = inputs.body !== undefined && method !== "GET" && method !== "HEAD";
    const res = await safeFetch(
      url,
      {
        method,
        headers: { ...(hasBody ? { "content-type": "application/json" } : {}), ...headers },
        body: hasBody
          ? typeof inputs.body === "string"
            ? (inputs.body as string)
            : JSON.stringify(inputs.body)
          : undefined,
      },
      deps.fetch,
    );
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // non-JSON response — keep the text
    }
    // Opt-in loud failure: a step that POSTs to Slack/GitHub/etc. should FAIL
    // the flow on a 4xx/5xx instead of reporting a phantom success. Off by
    // default so flows that branch on `status` (e.g. healthchecks) still work.
    if (inputs.failOnError && res.status >= 400) {
      throw new Error(`http step: ${method} ${new URL(url).host} returned ${res.status}`);
    }
    return { output: { status: res.status, body } };
  },

  agent: async (inputs, ctx, deps) => {
    const output = await deps.runAgent({
      agentId: inputs.agentId as string | undefined,
      task: String(inputs.task ?? ""),
      // Task-scoped budget: a flow's agent step can cap its agent-loop rounds
      // (e.g. a scheduled digest that should finish fast).
      maxRounds: typeof inputs.maxRounds === "number" ? inputs.maxRounds : undefined,
      ctx,
    });
    return { output };
  },
};

/** True when a native handler exists for this step's piece/action. */
export function hasNativePiece(step: FlowStep): boolean {
  return Boolean(PIECES[step.piece] ?? (step.action ? PIECES[step.action] : undefined));
}

function describeUnimplementedStep(step: FlowStep, inputs: Record<string, unknown>): string {
  const label = step.action ? `${step.piece}.${step.action}` : step.piece;
  return (
    `Perform the "${label}" action with these inputs:\n` +
    `${JSON.stringify(inputs, null, 2)}\n` +
    `Return the result of the action.`
  );
}

/* ---------- engine ---------- */

interface StepsOutcome {
  results: StepResult[];
  failed: boolean;
  error?: string;
}

/** Marks a step and everything after it as skipped (for a complete trace). */
function skipFrom(steps: FlowStep[], from: number, results: StepResult[]): void {
  for (const later of steps.slice(from)) {
    results.push({ id: later.id, piece: later.piece, status: "SKIPPED" });
  }
}

/**
 * Runs an ordered list of steps against a shared context. Recurses for
 * `branch` (runs one sub-path) and `loop` (runs its body once per item).
 * A failing step fails the list (remaining steps skipped); a false `condition`
 * stops the rest of THIS list (without failing).
 */
async function runSteps(
  steps: FlowStep[],
  ctx: FlowContext,
  deps: ResolvedDeps,
): Promise<StepsOutcome> {
  const results: StepResult[] = [];
  let stopped = false;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (stopped) {
      results.push({ id: step.id, piece: step.piece, status: "SKIPPED" });
      continue;
    }
    const inputs = interpolate(step.inputs ?? {}, ctx) as Record<string, unknown>;
    try {
      if (step.piece === "branch") {
        const matched = evalCondition(inputs.first, String(inputs.operator ?? "equals"), inputs.second);
        const path = matched ? step.branches?.whenTrue : step.branches?.whenFalse;
        const sub = path && path.length ? await runSteps(path, ctx, deps) : { results: [], failed: false };
        ctx.steps[step.id] = { matched };
        results.push({
          id: step.id,
          piece: "branch",
          status: sub.failed ? "FAILED" : "SUCCEEDED",
          output: { matched },
          children: sub.results,
        });
        if (sub.failed) {
          skipFrom(steps, i + 1, results);
          return { results, failed: true, error: sub.error };
        }
      } else if (step.piece === "loop") {
        const allItems = Array.isArray(inputs.items) ? inputs.items : [];
        // `items` is trigger-controlled; cap the fan-out so a huge payload can't
        // spawn unbounded agent runs / http calls. Truncate loudly rather than
        // silently, so the run trace shows work was dropped.
        const items = allItems.slice(0, MAX_LOOP_ITERATIONS);
        if (allItems.length > items.length) {
          deps.log(
            `loop: ${allItems.length} items exceeds cap ${MAX_LOOP_ITERATIONS}; processing first ${items.length} only`,
          );
        }
        const children: StepResult[] = [];
        let failed = false;
        let error: string | undefined;
        for (let idx = 0; idx < items.length && !failed; idx++) {
          // Child context exposes {{item}}/{{index}}; step outputs stay shared.
          const sub = step.loop?.length
            ? await runSteps(step.loop, { ...ctx, item: items[idx], index: idx }, deps)
            : { results: [], failed: false };
          children.push(...sub.results);
          if (sub.failed) {
            failed = true;
            error = sub.error;
          }
        }
        ctx.steps[step.id] = { count: items.length };
        results.push({
          id: step.id,
          piece: "loop",
          status: failed ? "FAILED" : "SUCCEEDED",
          output: { count: items.length },
          children,
        });
        if (failed) {
          skipFrom(steps, i + 1, results);
          return { results, failed: true, error };
        }
      } else {
        const handler = PIECES[step.piece] ?? (step.action ? PIECES[step.action] : undefined);
        let output: unknown;
        let stop = false;
        if (handler) {
          const r = await handler(inputs, ctx, deps);
          output = r.output;
          stop = Boolean(r.stop);
        } else {
          // No native piece → delegate to an Arken agent (graceful degradation).
          output = await deps.runAgent({ task: describeUnimplementedStep(step, inputs), ctx });
        }
        ctx.steps[step.id] = output;
        results.push({ id: step.id, piece: step.piece, status: "SUCCEEDED", output });
        if (stop) stopped = true;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({ id: step.id, piece: step.piece, status: "FAILED", error: message });
      skipFrom(steps, i + 1, results);
      return { results, failed: true, error: message };
    }
  }

  return { results, failed: false };
}

/**
 * Runs a flow to completion. Steps execute in order (with branch/loop recursion);
 * a failing step fails the run and skips the rest; a false top-level `condition`
 * stops the remaining steps (the run still succeeds). The output is the last
 * succeeded top-level step's output.
 */
export async function runFlow(
  def: FlowDefinition,
  trigger: unknown,
  rawDeps: FlowEngineDeps = {},
): Promise<FlowRunResult> {
  const deps = resolveDeps(rawDeps);
  const ctx: FlowContext = { trigger, steps: {} };
  const { results, failed, error } = await runSteps(def.steps, ctx, deps);
  const lastSucceeded = [...results].reverse().find((r) => r.status === "SUCCEEDED");
  return {
    status: failed ? "FAILED" : "SUCCEEDED",
    steps: results,
    output: lastSucceeded?.output,
    error,
  };
}
