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

import { assertSafeUrl, safeFetch } from "../lib/safe-fetch";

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
  /**
   * Resolves a named app connection (e.g. "github") to a bearer token for the
   * running workspace, or null if not connected. This is how a flow authenticates
   * an `http` step natively — the same per-workspace credential store the MCP
   * tools use — so imported flows run WITHOUT Activepieces at runtime.
   */
  resolveConnectionToken?: (ref: string) => Promise<string | null>;
  /**
   * Runs a named native app action (e.g. github.create_issue) with the
   * workspace's stored credential, returning the action's result. Lets a flow
   * step bound to a native app run without the AP agent bridge.
   */
  runAppAction?: (provider: string, action: string, inputs: Record<string, unknown>) => Promise<unknown>;
}

interface ResolvedDeps {
  fetch: typeof fetch;
  runAgent: (input: { agentId?: string; task: string; maxRounds?: number; ctx: FlowContext }) => Promise<unknown>;
  log: (message: string) => void;
  resolveConnectionToken: (ref: string) => Promise<string | null>;
  runAppAction: (provider: string, action: string, inputs: Record<string, unknown>) => Promise<unknown>;
}

/** Apps with a native action runner (executeGitHubTool etc.) — a step bound to
 *  one of these with an `action` runs natively instead of via the agent bridge. */
const NATIVE_APP_PROVIDERS = new Set(["github", "slack", "google"]);

function resolveDeps(deps: FlowEngineDeps): ResolvedDeps {
  return {
    fetch: deps.fetch ?? fetch,
    runAgent:
      deps.runAgent ??
      (async () => {
        throw new Error("This step needs an agent, but no agent runner is configured.");
      }),
    log: deps.log ?? (() => undefined),
    resolveConnectionToken: deps.resolveConnectionToken ?? (async () => null),
    runAppAction:
      deps.runAppAction ??
      (async () => {
        throw new Error("This step needs an app action runner, but none is configured.");
      }),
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

// A `loop` runs its body once per element of `items`, which is trigger-controlled;
// cap the fan-out so one webhook payload can't spawn a million agent runs.
const MAX_LOOP_ITERATIONS = 1000;

// SSRF-safe URL validation + redirect-revalidating fetch live in ../lib/safe-fetch
// (shared with the Browser MCP tool). Alias kept for readability at the call site.
const assertSafeHttpUrl = assertSafeUrl;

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
    // Native auth: `connection: "github"` injects the workspace's stored bearer
    // token for that app — the same credential store the MCP tools use — so an
    // imported flow authenticates real app calls WITHOUT Activepieces at runtime.
    if (inputs.connection && !headers.authorization && !headers.Authorization) {
      const token = await deps.resolveConnectionToken(String(inputs.connection));
      if (!token) {
        throw new Error(`http step: no connected "${inputs.connection}" account for this workspace`);
      }
      headers.authorization = `Bearer ${token}`;
    }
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

/**
 * True when the engine runs this step WITHOUT the agent bridge / Activepieces:
 * a native piece, a structural branch/loop, or a named action on a natively-
 * supported app (github/slack/google). Used to measure a tenant's remaining AP
 * dependence before decommissioning its per-tenant AP container.
 */
export function isStepNative(step: FlowStep): boolean {
  if (step.piece === "branch" || step.piece === "loop") return true;
  if (hasNativePiece(step)) return true;
  return NATIVE_APP_PROVIDERS.has(step.piece) && Boolean(step.action);
}

/**
 * The de-duplicated non-native piece slugs in a flow definition (recursing into
 * branch/loop bodies) — i.e. the steps that still fall to the agent bridge / AP.
 * Empty means the whole flow runs natively (safe to run without AP).
 */
export function nonNativePieces(def: FlowDefinition): string[] {
  const found = new Set<string>();
  const walk = (steps: FlowStep[] = []): void => {
    for (const s of steps) {
      if (!isStepNative(s)) found.add(s.action ? `${s.piece}.${s.action}` : s.piece);
      walk(s.branches?.whenTrue);
      walk(s.branches?.whenFalse);
      walk(s.loop);
    }
  };
  walk(def.steps);
  return [...found].sort();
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
        } else if (NATIVE_APP_PROVIDERS.has(step.piece) && step.action) {
          // A named action on a natively-supported app (github/slack/google) →
          // run it with the workspace's stored credential, no Activepieces.
          output = await deps.runAppAction(step.piece, step.action, inputs);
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
