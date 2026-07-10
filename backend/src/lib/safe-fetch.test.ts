import { describe, it, expect, vi } from "vitest";
import { assertSafeUrl, safeFetch } from "./safe-fetch";

describe("assertSafeUrl", () => {
  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1/",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[fe80::1]/",
    "http://2130706433/", // decimal-encoded 127.0.0.1
    "http://localhost/",
    "http://foo.internal/",
    "http://metadata.google.internal/",
  ])("blocks %s", (url) => {
    expect(() => assertSafeUrl(url)).toThrow(/blocked (private\/loopback address|internal host)/);
  });

  it.each(["https://api.github.com/repos/x/y", "http://example.com/", "https://8.8.8.8/"])(
    "allows public %s",
    (url) => {
      expect(() => assertSafeUrl(url)).not.toThrow();
    }
  );

  it("rejects non-http(s) schemes", () => {
    expect(() => assertSafeUrl("file:///etc/passwd")).toThrow(/only http/);
    expect(() => assertSafeUrl("gopher://x")).toThrow(/only http/);
  });
});

describe("safeFetch", () => {
  it("re-validates redirects — a public URL that 302s to metadata is blocked", async () => {
    const fetchFn = (async (url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      if (String(url).includes("attacker")) {
        return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
      }
      return new Response("secret", { status: 200 });
    }) as unknown as typeof fetch;
    await expect(safeFetch("https://attacker.test/x", {}, fetchFn)).rejects.toThrow(
      /blocked private\/loopback address/
    );
  });

  it("passes an AbortSignal and returns the response on success", async () => {
    let sawSignal = false;
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      sawSignal = init?.signal instanceof AbortSignal;
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const res = await safeFetch("https://api.test/ok", {}, fetchFn);
    expect(res.status).toBe(200);
    expect(sawSignal).toBe(true);
  });

  it("follows a safe redirect and returns the final response", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).endsWith("/start")) {
        return new Response(null, { status: 302, headers: { location: "https://api.test/final" } });
      }
      return new Response("done", { status: 200 });
    }) as unknown as typeof fetch;
    const res = await safeFetch("https://api.test/start", {}, fetchFn);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("done");
  });

  it("gives up after too many redirects", async () => {
    const fetchFn = (async (url: string) =>
      new Response(null, {
        status: 302,
        headers: { location: `${url}/again` },
      })) as unknown as typeof fetch;
    await expect(safeFetch("https://api.test/loop", {}, fetchFn)).rejects.toThrow(/too many redirects/);
  });
});
