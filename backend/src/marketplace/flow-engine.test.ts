import { describe, it, expect, vi } from "vitest";
import { runFlow, interpolate, nonNativePieces, isStepNative, type FlowDefinition, type FlowContext } from "./flow-engine";

describe("interpolate", () => {
  const ctx: FlowContext = {
    trigger: { body: { email: "a@b.com", count: 3 }, tags: ["x", "y"] },
    steps: { s1: { status: 200, body: { id: 42 } } },
  };

  it("returns the raw value (type-preserving) for a whole-string ref", () => {
    expect(interpolate("{{trigger.body.count}}", ctx)).toBe(3);
    expect(interpolate("{{steps.s1.body}}", ctx)).toEqual({ id: 42 });
  });

  it("stringifies refs embedded in text", () => {
    expect(interpolate("hi {{trigger.body.email}}!", ctx)).toBe("hi a@b.com!");
    expect(interpolate("id={{steps.s1.body.id}}", ctx)).toBe("id=42");
  });

  it("resolves refs nested in objects and arrays", () => {
    expect(interpolate({ to: "{{trigger.body.email}}", n: "{{trigger.body.count}}" }, ctx)).toEqual({
      to: "a@b.com",
      n: 3,
    });
    expect(interpolate(["{{trigger.tags}}", "lit"], ctx)).toEqual([["x", "y"], "lit"]);
  });

  it("renders a missing path as empty string inline", () => {
    expect(interpolate("v={{trigger.body.nope}}", ctx)).toBe("v=");
    expect(interpolate("{{trigger.body.nope}}", ctx)).toBeUndefined();
  });
});

describe("runFlow", () => {
  it("passes data between steps and returns the last output", async () => {
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        { id: "greet", piece: "transform", inputs: { value: "Hello {{trigger.name}}" } },
        { id: "wrap", piece: "transform", inputs: { value: { message: "{{steps.greet}}" } } },
      ],
    };
    const res = await runFlow(def, { name: "Karim" });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.steps.map((s) => s.status)).toEqual(["SUCCEEDED", "SUCCEEDED"]);
    expect(res.output).toEqual({ message: "Hello Karim" });
  });

  it("skips downstream steps when a condition is false (run still succeeds)", async () => {
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        { id: "gate", piece: "condition", inputs: { first: "{{trigger.type}}", operator: "equals", second: "issue" } },
        { id: "after", piece: "log", inputs: { message: "should not run" } },
      ],
    };
    const log = vi.fn();
    const res = await runFlow(def, { type: "pull_request" }, { log });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.steps[0].output).toEqual({ result: false });
    expect(res.steps[1].status).toBe("SKIPPED");
    expect(log).not.toHaveBeenCalled();
  });

  it("runs downstream steps when the condition passes", async () => {
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        { id: "gate", piece: "condition", inputs: { first: "{{trigger.type}}", operator: "equals", second: "issue" } },
        { id: "shout", piece: "log", inputs: { message: "issue: {{trigger.title}}" } },
      ],
    };
    const log = vi.fn();
    const res = await runFlow(def, { type: "issue", title: "Bug" }, { log });
    expect(res.steps[1].status).toBe("SUCCEEDED");
    expect(log).toHaveBeenCalledWith("issue: Bug");
  });

  it("executes an http step with an injected fetch and exposes status+body", async () => {
    let calledUrl = "";
    const fakeFetch = (async (url: string) => {
      calledUrl = String(url);
      return new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [{ id: "call", piece: "http", inputs: { url: "https://api.test/{{trigger.id}}", method: "POST", body: { hi: 1 } } }],
    };
    const res = await runFlow(def, { id: "abc" }, { fetch: fakeFetch });
    expect(res.status).toBe("SUCCEEDED");
    expect(calledUrl).toBe("https://api.test/abc");
    expect(res.output).toEqual({ status: 201, body: { ok: true } });
  });

  it("http returns non-2xx status WITHOUT failing (flows can branch on status)", async () => {
    const fakeFetch = (async () =>
      new Response("nope", { status: 404 })) as unknown as typeof fetch;
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [{ id: "post", piece: "http", inputs: { url: "https://slack.test/hook", method: "POST", body: { t: 1 } } }],
    };
    const res = await runFlow(def, {}, { fetch: fakeFetch });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.output).toEqual({ status: 404, body: "nope" });
  });

  it("http with failOnError FAILS the flow on 4xx/5xx (loud integration failure)", async () => {
    const fakeFetch = (async () =>
      new Response("forbidden", { status: 403 })) as unknown as typeof fetch;
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        { id: "post", piece: "http", inputs: { url: "https://api.github.test/x", method: "POST", body: {}, failOnError: true } },
        { id: "after", piece: "log", inputs: { message: "unreachable" } },
      ],
    };
    const log = vi.fn();
    const res = await runFlow(def, {}, { fetch: fakeFetch, log });
    expect(res.status).toBe("FAILED");
    expect(res.error).toContain("403");
    expect(res.steps[0].status).toBe("FAILED");
    expect(res.steps[1].status).toBe("SKIPPED");
    expect(log).not.toHaveBeenCalledWith("unreachable");
  });

  it("delegates an unimplemented piece to the agent bridge", async () => {
    let agentTask = "";
    const runAgent = vi.fn(async (input: { agentId?: string; task: string }) => {
      agentTask = input.task;
      return { delivered: true };
    });
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [{ id: "sheet", piece: "google-sheets", action: "insert_row", inputs: { row: "{{trigger.name}}" } }],
    };
    const res = await runFlow(def, { name: "Lea" }, { runAgent });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.output).toEqual({ delivered: true });
    expect(runAgent).toHaveBeenCalledOnce();
    expect(agentTask).toContain("google-sheets.insert_row");
    expect(agentTask).toContain("Lea"); // interpolated input included
  });

  it("fails the run on a throwing step and skips the rest", async () => {
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        { id: "bad", piece: "http", inputs: { url: "" } }, // http requires a url → throws
        { id: "never", piece: "log", inputs: { message: "x" } },
      ],
    };
    const res = await runFlow(def, {});
    expect(res.status).toBe("FAILED");
    expect(res.error).toContain("url");
    expect(res.steps[0].status).toBe("FAILED");
    expect(res.steps[1].status).toBe("SKIPPED");
  });
});

describe("runFlow — branch", () => {
  const branchFlow = (whenTrueMsg: string, whenFalseMsg: string): FlowDefinition => ({
    trigger: { type: "webhook" },
    steps: [
      {
        id: "route",
        piece: "branch",
        inputs: { first: "{{trigger.kind}}", operator: "equals", second: "issue" },
        branches: {
          whenTrue: [{ id: "t", piece: "log", inputs: { message: whenTrueMsg } }],
          whenFalse: [{ id: "f", piece: "log", inputs: { message: whenFalseMsg } }],
        },
      },
    ],
  });

  it("runs the whenTrue path and records children when the condition matches", async () => {
    const log = vi.fn();
    const res = await runFlow(branchFlow("yes", "no"), { kind: "issue" }, { log });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.steps[0].output).toEqual({ matched: true });
    expect(res.steps[0].children?.[0]).toMatchObject({ id: "t", status: "SUCCEEDED" });
    expect(log).toHaveBeenCalledWith("yes");
    expect(log).not.toHaveBeenCalledWith("no");
  });

  it("runs the whenFalse path when the condition does not match", async () => {
    const log = vi.fn();
    const res = await runFlow(branchFlow("yes", "no"), { kind: "pr" }, { log });
    expect(res.steps[0].output).toEqual({ matched: false });
    expect(log).toHaveBeenCalledWith("no");
  });

  it("fails the flow when a branch child fails", async () => {
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        {
          id: "route",
          piece: "branch",
          inputs: { first: 1, operator: "equals", second: 1 },
          branches: { whenTrue: [{ id: "boom", piece: "http", inputs: { url: "" } }] },
        },
        { id: "after", piece: "log", inputs: { message: "x" } },
      ],
    };
    const res = await runFlow(def, {});
    expect(res.status).toBe("FAILED");
    expect(res.steps[0].status).toBe("FAILED");
    expect(res.steps[1].status).toBe("SKIPPED");
  });
});

describe("runFlow — loop", () => {
  it("runs the body once per item with {{item}}/{{index}} in scope", async () => {
    const log = vi.fn();
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        {
          id: "each",
          piece: "loop",
          inputs: { items: "{{trigger.names}}" },
          loop: [{ id: "greet", piece: "log", inputs: { message: "hi {{item}} #{{index}}" } }],
        },
      ],
    };
    const res = await runFlow(def, { names: ["a", "b", "c"] }, { log });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.steps[0].output).toEqual({ count: 3 });
    expect(res.steps[0].children).toHaveLength(3);
    expect(log).toHaveBeenNthCalledWith(1, "hi a #0");
    expect(log).toHaveBeenNthCalledWith(3, "hi c #2");
  });

  it("treats a non-array items value as an empty loop", async () => {
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [{ id: "each", piece: "loop", inputs: { items: "{{trigger.nope}}" }, loop: [{ id: "x", piece: "log", inputs: {} }] }],
    };
    const res = await runFlow(def, {});
    expect(res.status).toBe("SUCCEEDED");
    expect(res.steps[0].output).toEqual({ count: 0 });
  });

  it("caps trigger-controlled fan-out at 1000 iterations and logs the truncation", async () => {
    const log = vi.fn();
    const items = Array.from({ length: 1001 }, (_, i) => i);
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        {
          id: "each",
          piece: "loop",
          inputs: { items: "{{trigger.items}}" },
          loop: [{ id: "noop", piece: "transform", inputs: { value: "{{item}}" } }],
        },
      ],
    };
    const res = await runFlow(def, { items }, { log });
    expect(res.status).toBe("SUCCEEDED");
    // Only the first 1000 elements are processed — a huge payload cannot spawn
    // unbounded downstream work from a single trigger.
    expect(res.steps[0].output).toEqual({ count: 1000 });
    expect(res.steps[0].children).toHaveLength(1000);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("exceeds cap 1000"));
  });
});

describe("nonNativePieces — AP decommission readiness", () => {
  it("counts native pieces, structural steps, and native app actions as native", () => {
    expect(isStepNative({ id: 'a', piece: 'http', inputs: {} })).toBe(true)
    expect(isStepNative({ id: 'b', piece: 'transform', inputs: {} })).toBe(true)
    expect(isStepNative({ id: 'c', piece: 'branch', inputs: {} })).toBe(true)
    expect(isStepNative({ id: 'd', piece: 'github', action: 'list_repos', inputs: {} })).toBe(true)
    // A long-tail AP app with no native handler is NOT native.
    expect(isStepNative({ id: 'e', piece: 'notion', action: 'create_page', inputs: {} })).toBe(false)
  })

  it("finds no blockers for a fully-native flow (safe to run without AP)", () => {
    const def: FlowDefinition = {
      trigger: { type: 'webhook' },
      steps: [
        { id: 's1', piece: 'http', inputs: { url: 'https://api.github.com/user/repos', connection: 'github' } },
        { id: 's2', piece: 'github', action: 'create_issue', inputs: {} },
      ],
    }
    expect(nonNativePieces(def)).toEqual([])
  })

  it("reports long-tail AP pieces (incl. nested in branch/loop) as blockers", () => {
    const def: FlowDefinition = {
      trigger: { type: 'webhook' },
      steps: [
        { id: 's1', piece: 'http', inputs: {} },
        {
          id: 's2', piece: 'branch', inputs: {},
          branches: {
            whenTrue: [{ id: 't', piece: 'notion', action: 'create_page', inputs: {} }],
            whenFalse: [{ id: 'f', piece: 'loop', inputs: {}, loop: [{ id: 'l', piece: 'airtable', action: 'insert', inputs: {} }] }],
          },
        },
      ],
    }
    expect(nonNativePieces(def)).toEqual(['airtable.insert', 'notion.create_page'])
  })
})

describe("runFlow — native named app actions (no agent bridge, no AP)", () => {
  it("routes a github action to the native app runner with the step inputs", async () => {
    const runAppAction = vi.fn(async () => [{ fullName: 'me/arken', private: true }])
    const def: FlowDefinition = {
      trigger: { type: 'webhook' },
      steps: [{ id: 'repos', piece: 'github', action: 'list_repos', inputs: { per_page: 5 } }],
    }
    const res = await runFlow(def, {}, { runAppAction })
    expect(res.status).toBe('SUCCEEDED')
    expect(runAppAction).toHaveBeenCalledWith('github', 'list_repos', { per_page: 5 })
    expect(res.output).toEqual([{ fullName: 'me/arken', private: true }])
  })

  it("still delegates an unsupported app piece to the agent bridge", async () => {
    const runAgent = vi.fn(async () => ({ delivered: true }))
    const runAppAction = vi.fn()
    const def: FlowDefinition = {
      trigger: { type: 'webhook' },
      steps: [{ id: 's', piece: 'google-sheets', action: 'insert_row', inputs: {} }],
    }
    const res = await runFlow(def, {}, { runAgent, runAppAction })
    expect(res.status).toBe('SUCCEEDED')
    expect(runAppAction).not.toHaveBeenCalled() // google-sheets is not a native app
    expect(runAgent).toHaveBeenCalledOnce()
  })
})

describe("runFlow — native connection auth (Activepieces-free app actions)", () => {
  it("injects a stored connection token into the http Authorization header", async () => {
    let sentAuth: string | null = null
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers)
      sentAuth = h.get('authorization')
      return new Response(JSON.stringify([{ name: 'arken', private: true }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch
    // The workspace has a connected GitHub account → resolver returns its token.
    const resolveConnectionToken = vi.fn(async (ref: string) =>
      ref === 'github' ? 'gho_realtoken123' : null,
    )
    const def: FlowDefinition = {
      trigger: { type: 'webhook' },
      steps: [
        {
          id: 'repos',
          piece: 'http',
          inputs: { url: 'https://api.github.com/user/repos', connection: 'github' },
        },
      ],
    }
    const res = await runFlow(def, {}, { fetch: fakeFetch, resolveConnectionToken })
    expect(res.status).toBe('SUCCEEDED')
    // The native engine authenticated the call with the stored token — no AP.
    expect(sentAuth).toBe('Bearer gho_realtoken123')
    expect(res.output).toEqual({ status: 200, body: [{ name: 'arken', private: true }] })
    expect(resolveConnectionToken).toHaveBeenCalledWith('github')
  })

  it("fails clearly when the workspace has no connected account", async () => {
    const def: FlowDefinition = {
      trigger: { type: 'webhook' },
      steps: [{ id: 'repos', piece: 'http', inputs: { url: 'https://api.github.com/user/repos', connection: 'github' } }],
    }
    // Default resolver returns null (nothing connected).
    const res = await runFlow(def, {})
    expect(res.status).toBe('FAILED')
    expect(res.error).toContain('no connected "github" account')
  })
})

describe("runFlow — http SSRF guard", () => {
  const httpFlow = (url: string): FlowDefinition => ({
    trigger: { type: "webhook" },
    steps: [{ id: "call", piece: "http", inputs: { url } }],
  });
  const okFetch = (async () =>
    new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

  it.each([
    ["ipv4 metadata", "http://169.254.169.254/latest/meta-data/"],
    ["ipv4 loopback", "http://127.0.0.1/"],
    ["ipv4 private", "http://10.1.2.3/"],
    ["ipv6 loopback", "http://[::1]/"],
    ["ipv6 unspecified", "http://[::]/"],
    ["ipv4-mapped dotted metadata", "http://[::ffff:169.254.169.254]/"],
    ["ipv4-mapped hex metadata", "http://[::ffff:a9fe:a9fe]/"],
    ["ipv4-mapped dotted loopback", "http://[::ffff:127.0.0.1]/"],
    ["link-local ipv6", "http://[fe80::1]/"],
    ["decimal-encoded loopback", "http://2130706433/"],
  ])("blocks %s", async (_label, url) => {
    const res = await runFlow(httpFlow(url), {}, { fetch: okFetch });
    expect(res.status).toBe("FAILED");
    expect(res.error).toMatch(/blocked (private\/loopback address|internal host)/);
  });

  it("re-validates redirects — a public URL that 302s to metadata is blocked", async () => {
    const redirectFetch = (async (url: string, init?: RequestInit) => {
      // The guard must pass redirect:"manual" so we can inspect the hop.
      expect(init?.redirect).toBe("manual");
      if (String(url).includes("attacker")) {
        return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
      }
      return new Response("secret-metadata", { status: 200 });
    }) as unknown as typeof fetch;
    const res = await runFlow(httpFlow("https://attacker.test/redir"), {}, { fetch: redirectFetch });
    expect(res.status).toBe("FAILED");
    expect(res.error).toContain("blocked private/loopback address");
  });

  it("passes an AbortSignal so a hostile endpoint cannot hang the run forever", async () => {
    let sawSignal = false;
    const inspectFetch = (async (_url: string, init?: RequestInit) => {
      sawSignal = init?.signal instanceof AbortSignal;
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const res = await runFlow(httpFlow("https://api.test/ok"), {}, { fetch: inspectFetch });
    expect(res.status).toBe("SUCCEEDED");
    expect(sawSignal).toBe(true);
  });
});

describe("runFlow — logic pieces (filter/text/math)", () => {
  it("filter keeps array items matching a condition on a field", async () => {
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        {
          id: "big",
          piece: "filter",
          inputs: { items: "{{trigger.orders}}", field: "amount", operator: "greater_than", value: 100 },
        },
      ],
    };
    const res = await runFlow(def, { orders: [{ amount: 50 }, { amount: 150 }, { amount: 250 }] })
    expect(res.status).toBe("SUCCEEDED");
    expect(res.output).toEqual([{ amount: 150 }, { amount: 250 }]);
  });

  it("text does uppercase, concat, and replace", async () => {
    const run = (inputs: Record<string, unknown>) =>
      runFlow({ trigger: { type: "webhook" }, steps: [{ id: "t", piece: "text", inputs }] }, {});
    expect((await run({ operation: "uppercase", text: "hi" })).output).toBe("HI");
    expect((await run({ operation: "concat", parts: ["a", "b", "c"], separator: "-" })).output).toBe("a-b-c");
    expect((await run({ operation: "replace", text: "a.b.c", find: ".", replace: "/" })).output).toBe("a/b/c");
  });

  it("math computes and guards divide-by-zero", async () => {
    const run = (inputs: Record<string, unknown>) =>
      runFlow({ trigger: { type: "webhook" }, steps: [{ id: "m", piece: "math", inputs }] }, {});
    expect((await run({ operation: "multiply", a: 6, b: 7 })).output).toEqual({ result: 42 });
    expect((await run({ operation: "divide", a: 1, b: 0 })).output).toEqual({ result: NaN });
  });

  it("chains math → text → log into a fully native, succeeding flow", async () => {
    const log = vi.fn();
    const def: FlowDefinition = {
      trigger: { type: "webhook" },
      steps: [
        { id: "total", piece: "math", inputs: { operation: "multiply", a: "{{trigger.qty}}", b: "{{trigger.price}}" } },
        { id: "msg", piece: "text", inputs: { operation: "concat", parts: ["Total: $", "{{steps.total.result}}"], separator: "" } },
        { id: "record", piece: "log", inputs: { message: "{{steps.msg}}" } },
      ],
    };
    const res = await runFlow(def, { qty: 3, price: 20 }, { log });
    expect(res.status).toBe("SUCCEEDED");
    expect(log).toHaveBeenCalledWith("Total: $60");
  });
});

describe("runFlow — json/date pieces", () => {
  const run = (piece: string, inputs: Record<string, unknown>, trigger: unknown = {}) =>
    runFlow({ trigger: { type: "webhook" }, steps: [{ id: "s", piece, inputs }] }, trigger);

  it("json parses, stringifies, and gets a nested path", async () => {
    expect((await run("json", { operation: "parse", value: '{"a":1}' })).output).toEqual({ a: 1 });
    expect((await run("json", { operation: "stringify", value: { a: 1 } })).output).toBe('{"a":1}');
    expect((await run("json", { operation: "get", value: "{{trigger.body}}", path: "customer.tier" }, { body: { customer: { tier: "gold" } } })).output).toBe("gold");
  });

  it("json parse fails the flow on invalid JSON", async () => {
    const res = await run("json", { operation: "parse", value: "not json" });
    expect(res.status).toBe("FAILED");
    expect(res.error).toContain("valid JSON");
  });

  it("date formats and adds deterministically, and now() is a valid ISO string", async () => {
    expect((await run("date", { operation: "format", value: "2026-01-05T14:00:00Z" })).output).toBe("Jan 5, 2026");
    expect((await run("date", { operation: "add", value: "2026-01-05T00:00:00Z", unit: "days", amount: 2 })).output).toBe("2026-01-07T00:00:00.000Z");
    const now = (await run("date", { operation: "now" })).output as string;
    expect(Number.isNaN(new Date(now).getTime())).toBe(false);
  });
});
