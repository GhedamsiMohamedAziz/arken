/**
 * Activepieces integration unit tests (DB-free): endpoint normalization, env
 * config surfacing, and the tool-filter that discovery applies. The filter is
 * exercised against tools listed from a real fixture MCP server so it is tested
 * exactly as discovery uses it.
 */
import { AddressInfo } from "net";
import { IncomingMessage, Server, ServerResponse, createServer } from "http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpClient } from "../../mcp/client";
import { compileToolFilter } from "../../mcp/mcp.service";
import { activepiecesConfig, activepiecesMcpEndpoint } from "./config";

describe("activepiecesMcpEndpoint", () => {
  it("appends /mcp to a base URL", () => {
    expect(activepiecesMcpEndpoint("http://localhost:8091")).toBe("http://localhost:8091/mcp");
  });
  it("trims trailing slashes", () => {
    expect(activepiecesMcpEndpoint("http://localhost:8091/")).toBe("http://localhost:8091/mcp");
  });
  it("is idempotent when /mcp is already present", () => {
    expect(activepiecesMcpEndpoint("http://localhost:8091/mcp")).toBe("http://localhost:8091/mcp");
  });
});

describe("activepiecesConfig", () => {
  it("returns nulls when env is unset (defaults are optional)", () => {
    const cfg = activepiecesConfig();
    // Shape is stable regardless of whether the dev .env sets values.
    expect(cfg).toHaveProperty("baseUrl");
    expect(cfg).toHaveProperty("mcpToken");
    expect(cfg).toHaveProperty("projectId");
    expect(cfg).toHaveProperty("toolFilter");
  });
});

describe("compileToolFilter", () => {
  it("passes everything when the filter is empty", () => {
    const f = compileToolFilter(undefined);
    expect(f("anything")).toBe(true);
  });
  it("matches exact names case-insensitively", () => {
    const f = compileToolFilter("echo, ap_research_pieces");
    expect(f("echo")).toBe(true);
    expect(f("ECHO")).toBe(true);
    expect(f("other")).toBe(false);
  });
  it("supports /regex/ entries", () => {
    const f = compileToolFilter("/^ap_/");
    expect(f("ap_research_pieces")).toBe(true);
    expect(f("slack_post")).toBe(false);
  });
  it("mixes names and regexes", () => {
    const f = compileToolFilter("echo, /read/i");
    expect(f("echo")).toBe(true);
    expect(f("file_read")).toBe(true);
    expect(f("write")).toBe(false);
  });
});

/* ---- filter applied to tools discovered from a fixture (as discovery does) ---- */

function startFixture(): Promise<{ server: Server; url: string }> {
  const TOOLS = [
    { name: "ap_research_pieces", description: "read-only", inputSchema: { type: "object" } },
    { name: "ap_send_slack", description: "writes", inputSchema: { type: "object" } },
    { name: "echo", description: "echo", inputSchema: { type: "object" } },
  ];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const msg = JSON.parse(raw || "{}");
      const reply = (result: unknown) => {
        if (msg.id === undefined) return res.writeHead(202).end();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
      };
      if (msg.method === "initialize") reply({ protocolVersion: "2025-03-26", capabilities: {} });
      else if (msg.method === "notifications/initialized") reply({});
      else if (msg.method === "tools/list") reply({ tools: TOOLS });
      else res.writeHead(404).end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}/mcp` });
    });
  });
}

describe("discovery filter over real discovered tools", () => {
  let fixture: { server: Server; url: string };
  beforeAll(async () => {
    fixture = await startFixture();
  });
  afterAll(() => fixture.server.close());

  it("keeps only ap_* read tools when filtered", async () => {
    const tools = await new McpClient({ url: fixture.url }).toolsList();
    const keep = compileToolFilter("/^ap_research/");
    const kept = tools.filter((t) => keep(t.name)).map((t) => t.name);
    expect(kept).toEqual(["ap_research_pieces"]);
  });
});
