import { Router, Response } from "express";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { getEnabledModels } from "../llm/pricing";

/**
 * Tenant-facing list of models an agent may be configured with — the enabled
 * entries of the ModelPricing catalog. Powers the curated model picker so
 * agents can never be set to an unknown/unpriced model (which the gateway
 * would reject at call time).
 */
export const modelsRouter = Router();
modelsRouter.use(requireAuth);

modelsRouter.get("/", async (_req: AuthedRequest, res: Response) => {
  res.json({ models: await getEnabledModels() });
});
