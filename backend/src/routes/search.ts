import { Router, Response } from "express";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { searchEntities } from "../services/search.service";

export const searchRouter = Router();
searchRouter.use(requireAuth);

searchRouter.get("/", async (req: AuthedRequest, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q : "";
  res.json({ results: await searchEntities(req.auth!.tenantId, q) });
});
