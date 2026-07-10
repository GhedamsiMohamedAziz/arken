import { describe, it, expect, vi } from "vitest";
import type { Request, Response, NextFunction } from "express";
import { rateLimit } from "./rate-limit";

function call(mw: ReturnType<typeof rateLimit>, ip: string) {
  const req = { ip, socket: { remoteAddress: ip } } as unknown as Request;
  const status = vi.fn().mockReturnThis();
  const json = vi.fn().mockReturnThis();
  const setHeader = vi.fn();
  const res = { status, json, setHeader } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  mw(req, res, next);
  return { nexted: (next as unknown as ReturnType<typeof vi.fn>).mock.calls.length > 0, status };
}

describe("rateLimit", () => {
  it("allows up to `max` requests then 429s within a window", () => {
    const mw = rateLimit({ windowMs: 60_000, max: 3 });
    expect(call(mw, "1.1.1.1").nexted).toBe(true);
    expect(call(mw, "1.1.1.1").nexted).toBe(true);
    expect(call(mw, "1.1.1.1").nexted).toBe(true);
    const fourth = call(mw, "1.1.1.1");
    expect(fourth.nexted).toBe(false);
    expect(fourth.status).toHaveBeenCalledWith(429);
  });

  it("tracks each client IP independently", () => {
    const mw = rateLimit({ windowMs: 60_000, max: 1 });
    expect(call(mw, "2.2.2.2").nexted).toBe(true);
    expect(call(mw, "2.2.2.2").nexted).toBe(false); // second from same IP blocked
    expect(call(mw, "3.3.3.3").nexted).toBe(true); // different IP still allowed
  });

  it("starts a fresh window after the previous one expires", () => {
    vi.useFakeTimers();
    const mw = rateLimit({ windowMs: 1_000, max: 1 });
    expect(call(mw, "4.4.4.4").nexted).toBe(true);
    expect(call(mw, "4.4.4.4").nexted).toBe(false);
    vi.advanceTimersByTime(1_001);
    expect(call(mw, "4.4.4.4").nexted).toBe(true); // window reset
    vi.useRealTimers();
  });
});
