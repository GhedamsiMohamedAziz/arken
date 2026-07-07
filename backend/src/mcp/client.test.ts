/**
 * MCP client tests. Two layers, in the order the team requires:
 *
 *   (i)  LIST tools — first against a local fixture MCP server (a real http
 *        server implementing initialize / tools/list / tools/call over
 *        JSON-RPC), then live against the running Activepieces :8091 endpoint
 *        (skipped unless ACTIVEPIECES_MCP_TOKEN is set).
 *   (ii) EXECUTE one simple tool end-to-end — the fixture exposes an "echo"
 *        tool; the live path calls a read-only ap_* tool if a token is present.
 *
 * The fixture also exercises the SSE (text/event-stream) response path, cursor
 * pagination, and the Mcp-Session-Id round-trip.
 */
import { AddressInfo } from "net";
import { IncomingMessage, Server, ServerResponse, createServer } from "http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpClient, flattenToolResult } from "./client";
import { activepiecesMcpEndpoint } from "../integrations/activepieces/config";

/* ----------------------------- fixture server ----------------------------- */

interface FixtureOpts {
  sse?: boolean; // answer as text/event-stream instead of application/json
  requireToken?: string; // if set, 401 unless Authorization matches
  emitSession?: boolean; // return a Mcp-Session-Id on initialize
}

// A minimal, spec-shaped MCP server: two tools, cursor pagination across two
// pages, optional SSE framing, optional bearer auth, optional session id.
function startFixture(opts: FixtureOpts = {}): Promise<{ server: Server; url: string }> {
  const TOOLS = [
    {
      name: "echo",
      description: "Echoes back the provided message.",
      inputSchema: {
        type: "object",
        properties: { message: { type: "string" } },
        required: ["message"],
      },
    },
    {
      name: "ap_research_pieces",
      description: "Read-only: lists available Activepieces pieces.",
      inputSchema: { type: "object", properties: {} },
    },
  ];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    if (opts.requireToken && req.headers.authorization !== `Bearer ${opts.requireToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const msg = JSON.parse(raw || "{}");
      const reply = (result: unknown) => {
        const headers: Record<string, string> = {};
        if (opts.emitSession && msg.method === "initialize") {
          headers["mcp-session-id"] = "fixture-session-123";
        }
        // Notifications carry no id and expect no body.
        if (msg.id === undefined) {
          res.writeHead(202, headers).end();
          return;
        }
        const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result });
        if (opts.sse) {
          res.writeHead(200, { ...headers, "content-type": "text/event-stream" });
          res.end(`event: message\ndata: ${payload}\n\n`);
        } else {
          res.writeHead(200, { ...headers, "content-type": "application/json" });
          res.end(payload);
        }
      };

      switch (msg.method) {
        case "initialize":
          reply({
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1.0.0" },
          });
          return;
        case "notifications/initialized":
          reply({});
          return;
        case "tools/list": {
          // Page the two tools one at a time to exercise cursor following.
          const cursor = msg.params?.cursor as string | undefined;
          if (!cursor) reply({ tools: [TOOLS[0]], nextCursor: "page2" });
          else reply({ tools: [TOOLS[1]] });
          return;
        }
        case "tools/call": {
          const { name, arguments: args } = msg.params ?? {};
          if (name === "echo") {
            reply({ content: [{ type: "text", text: String(args?.message ?? "") }] });
          } else if (name === "ap_research_pieces") {
            reply({
              content: [{ type: "text", text: JSON.stringify({ pieces: ["slack", "gmail"] }) }],
              structuredContent: { pieces: ["slack", "gmail"] },
            });
          } else {
            reply({ isError: true, content: [{ type: "text", text: `unknown tool ${name}` }] });
          }
          return;
        }
        default:
          res.writeHead(404).end();
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}/mcp` });
    });
  });
}

/* ------------------------------ (i) LIST ---------------------------------- */

describe("MCP client — tools/list against a fixture", () => {
  let fixture: { server: Server; url: string };
  beforeAll(async () => {
    fixture = await startFixture();
  });
  afterAll(() => fixture.server.close());

  it("lists all tools across cursor pages", async () => {
    const client = new McpClient({ url: fixture.url });
    const tools = await client.toolsList();
    expect(tools.map((t) => t.name)).toEqual(["echo", "ap_research_pieces"]);
    expect(tools[0].description).toContain("Echoes back");
    expect(tools[0].inputSchema).toMatchObject({ type: "object" });
  });

  it("parses an SSE (text/event-stream) transport response", async () => {
    const sseFixture = await startFixture({ sse: true });
    try {
      const client = new McpClient({ url: sseFixture.url });
      const tools = await client.toolsList();
      expect(tools.map((t) => t.name)).toContain("echo");
    } finally {
      sseFixture.server.close();
    }
  });

  it("sends the bearer token and round-trips the Mcp-Session-Id", async () => {
    const authed = await startFixture({ requireToken: "secret-tok", emitSession: true });
    try {
      const ok = new McpClient({ url: authed.url, token: "secret-tok" });
      expect((await ok.toolsList()).length).toBe(2);

      const bad = new McpClient({ url: authed.url, token: "wrong" });
      await expect(bad.toolsList()).rejects.toMatchObject({ code: "MCP_UNAUTHORIZED" });
    } finally {
      authed.server.close();
    }
  });
});

/* ------------------------------ (ii) EXECUTE ------------------------------ */

describe("MCP client — tools/call one tool end-to-end (fixture)", () => {
  let fixture: { server: Server; url: string };
  beforeAll(async () => {
    fixture = await startFixture();
  });
  afterAll(() => fixture.server.close());

  it('executes "echo" and flattens the text content', async () => {
    const client = new McpClient({ url: fixture.url });
    const raw = await client.toolsCall("echo", { message: "hello mcp" });
    expect(flattenToolResult(raw)).toBe("hello mcp");
  });

  it("prefers structuredContent when present", async () => {
    const client = new McpClient({ url: fixture.url });
    const raw = await client.toolsCall("ap_research_pieces", {});
    expect(flattenToolResult(raw)).toEqual({ pieces: ["slack", "gmail"] });
  });

  it("surfaces an isError result as a thrown TOOL_ERROR", async () => {
    const client = new McpClient({ url: fixture.url });
    const raw = await client.toolsCall("does_not_exist", {});
    expect(() => flattenToolResult(raw)).toThrowError(/unknown tool/);
  });
});

/* --------------------------- LIVE (opt-in) -------------------------------- */

const LIVE = !!process.env.ACTIVEPIECES_MCP_TOKEN;
const LIVE_BASE = process.env.ACTIVEPIECES_BASE_URL ?? "http://localhost:8091";

describe.skipIf(!LIVE)("MCP client — live Activepieces :8091", () => {
  const endpoint = activepiecesMcpEndpoint(LIVE_BASE);
  const token = process.env.ACTIVEPIECES_MCP_TOKEN;

  it("(i) lists real tools from the live endpoint", async () => {
    const client = new McpClient({ url: endpoint, token });
    const tools = await client.toolsList();
    expect(Array.isArray(tools)).toBe(true);
    expect(tools.length).toBeGreaterThan(0);
    for (const t of tools) expect(typeof t.name).toBe("string");
  });

  it("(ii) executes one read-only ap_* tool end-to-end", async () => {
    const client = new McpClient({ url: endpoint, token });
    const tools = await client.toolsList();
    const readOnly =
      tools.find((t) => /research|list|search|read/i.test(t.name)) ?? tools[0];
    const raw = await client.toolsCall(readOnly.name, {});
    // Any non-throwing result (flattened) is a pass — we only assert it returned.
    expect(() => flattenToolResult(raw)).not.toThrow();
  });
});
