/**
 * Unit tests for the per-tenant Activepieces instance helpers that do NOT need
 * Docker or the database: port-range parsing, the bind test, and collision-free
 * host-port allocation (exercised with an injected `taken` set so no DB / real
 * container is involved).
 */
import { describe, expect, it } from "vitest";
import {
  allocateHostPort,
  apBaseUrl,
  apContainerName,
  apVolumeName,
  isPortFree,
  parsePortRange,
} from "./instance";

describe("parsePortRange", () => {
  it("parses a well-formed inclusive range", () => {
    expect(parsePortRange("8100-8199")).toEqual([8100, 8199]);
  });
  it("tolerates surrounding whitespace", () => {
    expect(parsePortRange("  8100 - 8199 ")).toEqual([8100, 8199]);
  });
  it("throws on a malformed range", () => {
    expect(() => parsePortRange("nope")).toThrow();
  });
  it("throws when start > end", () => {
    expect(() => parsePortRange("8200-8100")).toThrow();
  });
});

describe("naming helpers", () => {
  it("derives deterministic container/volume names and base URL", () => {
    expect(apContainerName("t1")).toBe("arken-ap-t1");
    expect(apVolumeName("t1")).toBe("arken-ap-t1");
    expect(apBaseUrl(8123)).toBe("http://localhost:8123");
  });
});

describe("allocateHostPort", () => {
  it("returns the first free port not already taken", async () => {
    // Reserve every port in the default range except the last one.
    const taken = new Set<number>();
    for (let p = 8100; p <= 8198; p++) taken.add(p);
    const port = await allocateHostPort(taken);
    expect(port).toBe(8199);
  });

  it("never allocates a port already claimed by another tenant", async () => {
    const taken = new Set<number>([8100, 8101, 8102]);
    const port = await allocateHostPort(taken);
    expect(taken.has(port)).toBe(false);
    expect(port).toBeGreaterThanOrEqual(8100);
    expect(port).toBeLessThanOrEqual(8199);
  });

  it("never returns the standalone AP port 8091 (outside range anyway)", async () => {
    const port = await allocateHostPort(new Set<number>());
    expect(port).not.toBe(8091);
  });

  it("throws when the whole range is exhausted", async () => {
    const taken = new Set<number>();
    for (let p = 8100; p <= 8199; p++) taken.add(p);
    await expect(allocateHostPort(taken)).rejects.toThrow();
  });
});

describe("isPortFree", () => {
  it("reports a bound port as not free", async () => {
    const { createServer } = await import("net");
    const srv = createServer();
    const port: number = await new Promise((resolve) => {
      srv.listen(0, "127.0.0.1", () => resolve((srv.address() as { port: number }).port));
    });
    try {
      expect(await isPortFree(port)).toBe(false);
    } finally {
      await new Promise((r) => srv.close(() => r(undefined)));
    }
  });
});
