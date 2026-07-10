import { Router, Request, Response } from "express";
import { getPublicReplay } from "../services/share.service";
import { rateLimit } from "../middleware/rate-limit";

/**
 * Auth-free surface: reachable without a session. The share TOKEN is the only
 * authorization, and the payload is already scrubbed of tenant internals in
 * share.service. Keep this router intentionally tiny.
 *
 * Rate-limited per IP: one request drives a multi-query trace assembly, so an
 * unthrottled loop is a DoS-amplification lever even though the 192-bit token
 * makes enumeration infeasible.
 */
export const publicRouter = Router();

publicRouter.use(rateLimit({ windowMs: 60_000, max: 60 }));

publicRouter.get("/replay/:token", async (req: Request, res: Response) => {
  const replay = await getPublicReplay(String(req.params.token));
  res.json({ replay });
});
