/**
 * Bootstrap pipeline unit tests. Docker (instance.ts), the workspace MCP-server
 * registration (service.ts), Prisma and crypto are all mocked; the Activepieces
 * REST surface is a real local http fixture so apClient.ts runs for real. No
 * container and no database are touched.
 */
import { AddressInfo } from "net";
import { Server, createServer } from "http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ensureTenantInstance: vi.fn(),
  ensureActivepiecesServer: vi.fn(),
  prismaUpdate: vi.fn(),
  prismaFindUnique: vi.fn(),
  mcpFindFirst: vi.fn(),
  mcpUpdate: vi.fn(),
}));

vi.mock("./instance", () => ({
  ensureTenantInstance: h.ensureTenantInstance,
  apBaseUrl: (p: number) => `http://localhost:${p}`,
}));
vi.mock("./service", () => ({
  ensureActivepiecesServer: h.ensureActivepiecesServer,
  ACTIVEPIECES_SERVER_NAME: "activepieces",
}));
vi.mock("../../prisma", () => ({
  prisma: {
    tenantActivepieces: { update: h.prismaUpdate, findUnique: h.prismaFindUnique },
    mCPServer: { findFirst: h.mcpFindFirst, update: h.mcpUpdate },
  },
}));
vi.mock("../../mcp/crypto", () => ({
  encryptSecret: (s: string) => `enc:${s}`,
  decryptSecret: (s: string) => s.replace(/^enc:/, ""),
}));

import { provisionTenantActivepieces } from "./bootstrap";

interface FixtureOpts {
  signupTaken?: boolean;
  mcpFail?: boolean;
}

function startAp(opts: FixtureOpts): Promise<{ server: Server; url: string; calls: string[] }> {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = (req.url || "").split("?")[0];
      calls.push(`${req.method} ${url}`);
      const json = (code: number, body: unknown) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url.endsWith("/authentication/sign-up")) {
        return opts.signupTaken ? json(409, { code: "EXISTING_USER" }) : json(200, { token: "jwt-owner", projectId: "proj-1" });
      }
      if (url.endsWith("/authentication/sign-in")) return json(200, { token: "jwt-signin", projectId: "proj-1" });
      if (url.endsWith("/users/me")) return json(200, { projectId: "proj-1" });
      if (url.includes("/mcp-server/token")) {
        return opts.mcpFail ? json(500, { message: "boom" }) : json(200, { token: "mcp-token-xyz", mcpServerUrl: "http://localhost/mcp" });
      }
      json(404, {});
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}`, calls });
    });
  });
}

function mockInstance(url: string) {
  h.ensureTenantInstance.mockResolvedValue({
    baseUrl: url,
    hostPort: 8100,
    row: {
      tenantId: "t1",
      hostPort: 8100,
      serviceEmail: null,
      servicePasswordEnc: null,
      projectId: null,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.prismaUpdate.mockResolvedValue({});
  // The workspace MCP server whose config JSON stores the encrypted owner
  // session (apSessionEnc), persisted at the end of provisioning.
  h.mcpFindFirst.mockResolvedValue({ id: "s1", config: {} });
  h.mcpUpdate.mockResolvedValue({});
  h.ensureActivepiecesServer.mockResolvedValue({ server: { id: "s1" }, tools: [{ name: "a" }, { name: "b" }] });
});

describe("provisionTenantActivepieces", () => {
  let fx: { server: Server; url: string; calls: string[] };
  afterEach(() => fx?.server.close());

  it("runs the full pipeline: sign-up → mint → ensureActivepiecesServer(discover)", async () => {
    fx = await startAp({});
    mockInstance(fx.url);

    const recap = await provisionTenantActivepieces("t1", "w1");

    expect(recap.status).toBe("RUNNING");
    expect(recap.projectId).toBe("proj-1");
    expect(recap.toolsCount).toBe(2);

    // Fresh instance → sign-up used, no sign-in fallback.
    expect(fx.calls).toContain("POST /api/v1/authentication/sign-up");
    expect(fx.calls).not.toContain("POST /api/v1/authentication/sign-in");

    // The workspace MCP server was registered with the minted token + discovery.
    expect(h.ensureActivepiecesServer).toHaveBeenCalledWith("t1", "w1", {
      baseUrl: fx.url,
      token: "mcp-token-xyz",
      projectId: "proj-1",
      discover: true,
    });

    // Status was persisted as RUNNING.
    const statuses = h.prismaUpdate.mock.calls.map((c) => (c[0] as { data?: { status?: string } }).data?.status);
    expect(statuses).toContain("RUNNING");
  });

  it("falls back to sign-in when the owner already exists", async () => {
    fx = await startAp({ signupTaken: true });
    mockInstance(fx.url);

    const recap = await provisionTenantActivepieces("t1", "w1");

    expect(recap.status).toBe("RUNNING");
    expect(fx.calls).toContain("POST /api/v1/authentication/sign-up");
    expect(fx.calls).toContain("POST /api/v1/authentication/sign-in");
    expect(h.ensureActivepiecesServer).toHaveBeenCalledOnce();
  });

  it("reports ERROR (never throws) when a downstream call fails", async () => {
    fx = await startAp({ mcpFail: true });
    mockInstance(fx.url);

    const recap = await provisionTenantActivepieces("t1", "w1");

    expect(recap.status).toBe("ERROR");
    expect(recap.lastError).toBeTruthy();
    // Never registered a server on failure.
    expect(h.ensureActivepiecesServer).not.toHaveBeenCalled();
    // Persisted the ERROR status.
    const statuses = h.prismaUpdate.mock.calls.map((c) => (c[0] as { data?: { status?: string } }).data?.status);
    expect(statuses).toContain("ERROR");
  });

  it("generates and stores encrypted service credentials on first run", async () => {
    fx = await startAp({});
    mockInstance(fx.url);

    await provisionTenantActivepieces("t1", "w1");

    // One update carried a generated serviceEmail + encrypted password.
    const credUpdate = h.prismaUpdate.mock.calls
      .map((c) => (c[0] as { data?: Record<string, unknown> }).data ?? {})
      .find((d) => "serviceEmail" in d);
    expect(credUpdate?.serviceEmail).toBe("svc-t1@arken.local");
    expect(String(credUpdate?.servicePasswordEnc)).toMatch(/^enc:/);
  });
});
