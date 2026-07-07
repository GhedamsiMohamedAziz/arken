import { HttpError } from "../middleware/error";

/**
 * Generic MCP client over the Streamable HTTP transport (JSON-RPC 2.0).
 *
 * Speaks the Model Context Protocol against any server that exposes a single
 * HTTP endpoint (e.g. Activepieces' `/mcp`). It is deliberately dependency-free
 * — plain fetch + JSON-RPC — so the host never needs the MCP SDK at runtime.
 *
 * Lifecycle for a tools/list or tools/call:
 *   1. POST initialize        → server capabilities + optional Mcp-Session-Id
 *   2. POST notifications/initialized (no id, no response expected)
 *   3. POST tools/list (cursor-paginated) or tools/call
 *
 * The transport may answer either as `application/json` or as an SSE stream
 * (`text/event-stream`) carrying a single `data:` JSON frame — both are parsed.
 * A `Mcp-Session-Id` returned by initialize is echoed back on every later call.
 */

const PROTOCOL_VERSION = "2025-03-26";
const DEFAULT_TIMEOUT_MS = 15_000;
const CLIENT_INFO = { name: "arken", version: "1.0.0" };

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpClientOptions {
  /** Full transport endpoint, e.g. http://localhost:8091/mcp */
  url: string;
  /** Optional bearer token — sent as `Authorization: Bearer <token>`. */
  token?: string | null;
  /** Per-call timeout in milliseconds (default 15s). */
  timeoutMs?: number;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** A single JSON-RPC session against one MCP endpoint. */
export class McpClient {
  private readonly url: string;
  private readonly token: string | null;
  private readonly timeoutMs: number;
  private sessionId: string | null = null;
  private initialized = false;
  private nextId = 1;

  constructor(opts: McpClientOptions) {
    this.url = opts.url;
    this.token = opts.token ?? null;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    return headers;
  }

  /** Low-level JSON-RPC call. `notify` sends a notification (no id, no result). */
  private async rpc(method: string, params: unknown, notify = false): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          jsonrpc: "2.0",
          ...(notify ? {} : { id: this.nextId++ }),
          method,
          params,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new HttpError(504, "MCP_TIMEOUT", `MCP ${method} timed out after ${this.timeoutMs}ms.`);
      }
      throw new HttpError(502, "MCP_UNREACHABLE", `MCP ${method} failed: ${errMsg(err)}`);
    } finally {
      clearTimeout(timer);
    }

    // The server may hand back a session id on initialize; keep it for later.
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;

    if (res.status === 401 || res.status === 403) {
      throw new HttpError(
        401,
        "MCP_UNAUTHORIZED",
        "MCP server rejected the token (401). For Activepieces regenerate it via POST /v1/projects/:projectId/mcp-server/token."
      );
    }

    // Notifications get 202/204 with no body — nothing to parse.
    if (notify) return undefined;

    const raw = await res.text();
    if (!res.ok) {
      throw new HttpError(502, "MCP_ERROR", `MCP ${method} returned HTTP ${res.status}: ${raw.slice(0, 300)}`);
    }
    const message = parseTransportBody(raw);
    if (!message) {
      throw new HttpError(502, "MCP_ERROR", `MCP ${method} returned an unparseable body.`);
    }
    if (message.error) {
      throw new HttpError(502, "MCP_ERROR", `MCP ${method}: ${message.error.message}`);
    }
    return message.result;
  }

  /** initialize → notifications/initialized. Idempotent. */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.rpc("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    await this.rpc("notifications/initialized", {}, true);
    this.initialized = true;
  }

  /** Lists every tool, following the `nextCursor` pagination to completion. */
  async toolsList(): Promise<McpToolDef[]> {
    await this.initialize();
    const tools: McpToolDef[] = [];
    let cursor: string | undefined;
    // Bound the loop so a misbehaving server can't spin forever.
    for (let page = 0; page < 50; page++) {
      const result = (await this.rpc("tools/list", cursor ? { cursor } : {})) as {
        tools?: Array<{ name?: unknown; description?: unknown; inputSchema?: unknown }>;
        nextCursor?: unknown;
      };
      for (const t of result.tools ?? []) {
        if (typeof t.name !== "string") continue;
        tools.push({
          name: t.name,
          description: typeof t.description === "string" ? t.description : "",
          inputSchema:
            t.inputSchema && typeof t.inputSchema === "object"
              ? (t.inputSchema as Record<string, unknown>)
              : {},
        });
      }
      cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  /** Calls one tool and returns the raw MCP `CallToolResult`. */
  async toolsCall(name: string, args: Record<string, unknown>): Promise<unknown> {
    await this.initialize();
    return this.rpc("tools/call", { name, arguments: args ?? {} });
  }
}

/**
 * Parses a transport response body that is either raw JSON or an SSE stream.
 * For SSE, returns the JSON carried by the LAST `data:` frame (the JSON-RPC
 * response), concatenating multi-line `data:` payloads per the SSE spec.
 */
function parseTransportBody(raw: string): JsonRpcResponse | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed) as JsonRpcResponse;
    } catch {
      return null;
    }
  }
  // SSE: gather data lines per event, keep the last event that parses as JSON-RPC.
  let last: JsonRpcResponse | null = null;
  let dataLines: string[] = [];
  const flush = () => {
    if (dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join("\n")) as JsonRpcResponse;
      if (parsed && typeof parsed === "object") last = parsed;
    } catch {
      // ignore non-JSON events (comments, keep-alives)
    }
    dataLines = [];
  };
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    } else if (line.trim() === "") {
      flush();
    }
  }
  flush();
  return last;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Flattens an MCP `CallToolResult` into a plain value suitable for returning to
 * a container: text content is concatenated, structuredContent preferred when
 * present, and `isError` surfaced as a thrown HttpError.
 */
export function flattenToolResult(result: unknown): unknown {
  if (!result || typeof result !== "object") return result;
  const r = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string; [k: string]: unknown }>;
  };
  const texts = (r.content ?? [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string);
  const flat =
    r.structuredContent !== undefined
      ? r.structuredContent
      : texts.length === 1
        ? tryJson(texts[0])
        : texts.length > 1
          ? texts.map(tryJson)
          : (r.content ?? null);
  if (r.isError) {
    const message = texts.length > 0 ? texts.join("\n") : "MCP tool reported an error.";
    throw new HttpError(502, "TOOL_ERROR", message.slice(0, 500));
  }
  return flat;
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
