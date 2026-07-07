#!/usr/bin/env node
/**
 * arken-mcp-bridge — a stdio MCP server that exposes Arken's workspace tools
 * (Activepieces, delegate_to_agent, …) to opencode.
 *
 * The workspace container is egress-locked and can only reach the LLM gateway,
 * so opencode cannot talk to the tenant's Activepieces instance directly. This
 * bridge speaks the MCP protocol on stdin/stdout and forwards every call to the
 * gateway's proxy (/internal/tools/v1/*), which routes it host-side and keeps
 * the tool-call events (cost, Office) intact.
 *
 * Env (passed by run-task → opencode → this process):
 *   ARKEN_GATEWAY  — gateway base URL (e.g. http://acme-egress:4001)
 *   ARKEN_TOKEN    — the run token (Bearer)
 */

const GATEWAY = process.env.ARKEN_GATEWAY;
const TOKEN = process.env.ARKEN_TOKEN;

let nameToServer = new Map();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}
function ok(id, result) {
  send({ jsonrpc: "2.0", id, result });
}
function fail(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function gatewayFetch(path, init) {
  const res = await fetch(`${GATEWAY}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { ok: res.ok, status: res.status, body };
}

async function listTools() {
  const { ok: good, body } = await gatewayFetch("/internal/tools/v1/list", { method: "GET" });
  const raw = good && body && Array.isArray(body.tools) ? body.tools : [];
  nameToServer = new Map();
  const tools = [];
  for (const t of raw) {
    nameToServer.set(t.name, t.server);
    tools.push({
      name: t.name,
      description: t.description || t.name,
      inputSchema:
        t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} },
    });
  }
  return tools;
}

async function callTool(name, args) {
  // Refresh the mapping if we don't know this tool yet.
  if (!nameToServer.has(name)) await listTools();
  const server = nameToServer.get(name);
  if (!server) throw new Error(`unknown tool "${name}"`);
  const { ok: good, status, body } = await gatewayFetch("/internal/tools/v1/call", {
    method: "POST",
    body: JSON.stringify({ server, tool: name, args: args ?? {} }),
  });
  if (!good) {
    const msg = body && body.error && body.error.message ? body.error.message : `gateway ${status}`;
    throw new Error(msg);
  }
  return body?.result ?? null;
}

async function handle(msg) {
  const { id, method, params } = msg;
  try {
    switch (method) {
      case "initialize":
        ok(id, {
          protocolVersion: params?.protocolVersion ?? "2024-11-05",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "arken", version: "1.0.0" },
        });
        return;
      case "notifications/initialized":
      case "notifications/cancelled":
        return; // notifications: no response
      case "ping":
        ok(id, {});
        return;
      case "tools/list":
        ok(id, { tools: await listTools() });
        return;
      case "tools/call": {
        const result = await callTool(params?.name, params?.arguments);
        const text = typeof result === "string" ? result : JSON.stringify(result);
        ok(id, { content: [{ type: "text", text }] });
        return;
      }
      default:
        if (id !== undefined) fail(id, -32601, `method not found: ${method}`);
        return;
    }
  } catch (err) {
    if (id !== undefined) {
      // Report as an MCP tool error so the model sees the failure text.
      if (method === "tools/call") ok(id, { isError: true, content: [{ type: "text", text: String(err?.message ?? err) }] });
      else fail(id, -32000, String(err?.message ?? err));
    }
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    void handle(msg);
  }
});
process.stdin.on("end", () => process.exit(0));
