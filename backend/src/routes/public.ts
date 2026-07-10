import { Router, Request, Response } from "express";
import { getPublicReplay } from "../services/share.service";

/**
 * Auth-free surface: reachable without a session. The share TOKEN is the only
 * authorization, and the payload is already scrubbed of tenant internals in
 * share.service. Keep this router intentionally tiny.
 */
export const publicRouter = Router();

publicRouter.get("/replay/:token", async (req: Request, res: Response) => {
  const replay = await getPublicReplay(String(req.params.token));
  res.json({ replay });
});
