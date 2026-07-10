import { NextFunction, Request, Response } from "express";

/**
 * Minimal in-process fixed-window rate limiter (no external dependency). Enough
 * to blunt DoS-amplification on the auth-free public surface, where one cheap
 * request triggers multi-query trace assembly. Keyed by client IP; a fresh
 * window starts every `windowMs`. Single-node only — a multi-node deployment
 * should move this to Redis (INCR + EXPIRE), same shape.
 */
export function rateLimit(opts: { windowMs: number; max: number }) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  // Sweep expired buckets so the map can't grow unbounded under scanning.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, b] of hits) if (b.resetAt <= now) hits.delete(key);
  }, opts.windowMs);
  sweep.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    const bucket = hits.get(key);
    if (!bucket || bucket.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + opts.windowMs });
      next();
      return;
    }
    if (bucket.count >= opts.max) {
      res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000));
      res.status(429).json({
        error: { code: "RATE_LIMITED", message: "Too many requests. Please slow down." },
      });
      return;
    }
    bucket.count += 1;
    next();
  };
}
