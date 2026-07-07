/**
 * Tenant isolation integration test (§2): tenant B must receive 404 — not
 * 403, not data — when reading, starting, or running tenant A's workspace.
 *
 * Requires the backend (npm run dev) and Postgres to be running. The
 * workspace is created for real (Docker required) and cleaned up at the end.
 *
 * Run: npm run test:isolation
 */
import assert from "node:assert/strict";

const API = process.env.API ?? "http://localhost:3001";

interface Json {
  [key: string]: any;
}

async function call(
  method: string,
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function register(label: string): Promise<string> {
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@isolation.test`;
  const res = await call("POST", "/api/auth/register", undefined, {
    name: `${label} user`,
    email,
    password: "password-123",
    organization: `${label} org`,
  });
  assert.equal(res.status, 201, `register ${label}: ${JSON.stringify(res.body)}`);
  return res.body.token as string;
}

async function main() {
  console.log("• registering tenant A and tenant B");
  const tokenA = await register("tenant-a");
  const tokenB = await register("tenant-b");

  console.log("• tenant A creates a workspace (real container)");
  const created = await call("POST", "/api/workspaces", tokenA, {
    name: `iso-${Date.now()}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const wsId = created.body.workspace.id as string;
  assert.ok(wsId);

  const agents = await call("GET", `/api/workspaces/${wsId}/agents`, tokenA);
  assert.equal(agents.status, 200);
  const agentId = agents.body.agents[0].id as string;

  try {
    console.log("• tenant A can read its own workspace");
    const own = await call("GET", `/api/workspaces/${wsId}`, tokenA);
    assert.equal(own.status, 200);

    console.log("• tenant B → GET workspace must be 404");
    const read = await call("GET", `/api/workspaces/${wsId}`, tokenB);
    assert.equal(read.status, 404, `expected 404, got ${read.status}`);

    console.log("• tenant B → start workspace must be 404");
    const start = await call("POST", `/api/workspaces/${wsId}/start`, tokenB);
    assert.equal(start.status, 404, `expected 404, got ${start.status}`);

    console.log("• tenant B → stop workspace must be 404");
    const stop = await call("POST", `/api/workspaces/${wsId}/stop`, tokenB);
    assert.equal(stop.status, 404, `expected 404, got ${stop.status}`);

    console.log("• tenant B → list agents must be 404");
    const agentList = await call("GET", `/api/workspaces/${wsId}/agents`, tokenB);
    assert.equal(agentList.status, 404, `expected 404, got ${agentList.status}`);

    console.log("• tenant B → create run must be 404");
    const run = await call("POST", `/api/workspaces/${wsId}/runs`, tokenB, {
      agentId,
      input: "steal the data",
    });
    assert.equal(run.status, 404, `expected 404, got ${run.status}`);

    console.log("• tenant B → delete workspace must be 404");
    const del = await call("DELETE", `/api/workspaces/${wsId}`, tokenB);
    assert.equal(del.status, 404, `expected 404, got ${del.status}`);

    console.log("• tenant B cannot see A's workspaces in its list");
    const list = await call("GET", "/api/workspaces", tokenB);
    assert.equal(list.status, 200);
    assert.equal(
      (list.body.workspaces as Json[]).some((w) => w.id === wsId),
      false,
      "tenant B's list leaked tenant A's workspace"
    );

    console.log("• unauthenticated → 401");
    const anon = await call("GET", `/api/workspaces/${wsId}`);
    assert.equal(anon.status, 401);

    /* ---------- Phase 2 resources ---------- */

    console.log("• tenant A's seeded workflow — tenant B → 404 everywhere");
    const wfList = await call("GET", `/api/workspaces/${wsId}/workflows`, tokenA);
    assert.equal(wfList.status, 200);
    const workflowId = wfList.body.workflows[0].id as string;

    const wfListB = await call("GET", `/api/workspaces/${wsId}/workflows`, tokenB);
    assert.equal(wfListB.status, 404, "workflow list must 404 for tenant B");
    const wfGetB = await call("GET", `/api/workflows/${workflowId}`, tokenB);
    assert.equal(wfGetB.status, 404, "workflow get must 404 for tenant B");
    const wfExecB = await call("POST", `/api/workflows/${workflowId}/executions`, tokenB, {
      input: "steal",
    });
    assert.equal(wfExecB.status, 404, "execution create must 404 for tenant B");
    const wfDelB = await call("DELETE", `/api/workflows/${workflowId}`, tokenB);
    assert.equal(wfDelB.status, 404, "workflow delete must 404 for tenant B");

    console.log("• MCP server — tenant B → 404; PAT config → 422");
    const mcp = await call("POST", `/api/workspaces/${wsId}/mcp-servers`, tokenA, {
      name: "github",
      type: "GITHUB",
      config: {},
      allowedTools: ["list_repos"],
    });
    assert.equal(mcp.status, 201, JSON.stringify(mcp.body));
    const mcpId = mcp.body.server.id as string;

    const mcpB = await call("GET", `/api/workspaces/${wsId}/mcp-servers`, tokenB);
    assert.equal(mcpB.status, 404, "mcp list must 404 for tenant B");
    const mcpConnectB = await call("POST", `/api/mcp-servers/${mcpId}/connect`, tokenB);
    assert.equal(mcpConnectB.status, 404, "mcp connect must 404 for tenant B");
    const mcpDelB = await call("DELETE", `/api/mcp-servers/${mcpId}`, tokenB);
    assert.equal(mcpDelB.status, 404, "mcp delete must 404 for tenant B");

    const pat = await call("POST", `/api/workspaces/${wsId}/mcp-servers`, tokenA, {
      name: "bad-github",
      type: "GITHUB",
      config: { apiKey: "ghp_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX" },
      allowedTools: ["list_repos"],
    });
    assert.equal(pat.status, 422, "PAT/API-key config must be rejected with 422");

    console.log("• run events + trace — tenant B → 404");
    const runB = await call("POST", `/api/workspaces/${wsId}/runs`, tokenA, {
      agentId,
      input: "isolation event probe",
    });
    assert.equal(runB.status, 202);
    const probeRunId = runB.body.runId as string;
    await new Promise((r) => setTimeout(r, 1500));

    const eventsB = await call("GET", `/api/runs/${probeRunId}/events`, tokenB);
    assert.equal(eventsB.status, 404, "events must 404 for tenant B");
    const traceB = await call("GET", `/api/runs/${probeRunId}/trace`, tokenB);
    assert.equal(traceB.status, 404, "trace must 404 for tenant B");
    const eventsA = await call("GET", `/api/runs/${probeRunId}/events`, tokenA);
    assert.equal(eventsA.status, 200);

    console.log("• no plaintext secret in event payloads");
    for (const evt of eventsA.body.events as Array<{ payload: unknown }>) {
      const json = JSON.stringify(evt.payload);
      assert.ok(!/ghp_[A-Za-z0-9]/.test(json), "event payload leaked a token-like value");
      assert.ok(!json.includes("Bearer "), "event payload leaked an Authorization value");
    }
  } finally {
    console.log("• cleanup: tenant A deletes the workspace");
    await call("POST", `/api/workspaces/${wsId}/stop`, tokenA).catch(() => undefined);
    await call("DELETE", `/api/workspaces/${wsId}?purge=true`, tokenA);
  }

  console.log("\n✔ tenant isolation holds: every cross-tenant access returned 404");
}

main().catch((err) => {
  console.error("\n✘ ISOLATION TEST FAILED:", err.message);
  process.exit(1);
});
