import { Router, Response } from "express";
import { z } from "zod";
import { Role } from "@prisma/client";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import { getWorkspace } from "../services/workspace.service";
import {
  analyzeApDependence,
  createFlow,
  deleteFlow,
  getFlow,
  getTemplate,
  installTemplate,
  listCategories,
  listFlowRuns,
  listFlows,
  listTemplates,
  runFlowNow,
  updateFlow,
} from "./service";
import type { FlowDefinition } from "./flow-engine";

export const marketplaceRouter = Router();
marketplaceRouter.use(requireAuth);

/* ---------- catalog ---------- */

marketplaceRouter.get("/templates", async (req: AuthedRequest, res: Response) => {
  const category = typeof req.query.category === "string" ? req.query.category : undefined;
  const q = typeof req.query.q === "string" ? req.query.q : undefined;
  const templates = await listTemplates({ category, q });
  res.json({ templates });
});

marketplaceRouter.get("/categories", async (_req: AuthedRequest, res: Response) => {
  res.json({ categories: await listCategories() });
});

marketplaceRouter.get("/templates/:id", async (req: AuthedRequest, res: Response) => {
  res.json({ template: await getTemplate(String(req.params.id)) });
});

/* ---------- install ---------- */

const InstallSchema = z.object({
  workspaceId: z.string().min(1),
  name: z.string().trim().min(2).max(50).optional(),
});

marketplaceRouter.post(
  "/templates/:id/install",
  requireRole(Role.ADMIN),
  validateBody(InstallSchema),
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    // Ensures the workspace belongs to the tenant (throws 404 otherwise).
    await getWorkspace(tenantId, req.body.workspaceId);
    const result = await installTemplate(tenantId, {
      workspaceId: req.body.workspaceId,
      templateId: String(req.params.id),
      name: req.body.name,
    });
    res.status(201).json(result);
  },
);

/* ---------- installed flows ---------- */

// Activepieces decommission-readiness: which enabled flows still need an AP-only
// piece. ready=true means the tenant's per-tenant AP container can be shut down.
marketplaceRouter.get(
  "/ap-dependence",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    res.json(await analyzeApDependence(req.auth!.tenantId));
  }
);

marketplaceRouter.get("/flows", async (req: AuthedRequest, res: Response) => {
  const workspaceId = typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined;
  res.json({ flows: await listFlows(req.auth!.tenantId, workspaceId) });
});

const CreateFlowSchema = z.object({
  workspaceId: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(2000).nullable().optional(),
  definition: z.unknown(), // validated in the service against the engine
});

marketplaceRouter.post(
  "/flows",
  requireRole(Role.ADMIN),
  validateBody(CreateFlowSchema),
  async (req: AuthedRequest, res: Response) => {
    const flow = await createFlow(req.auth!.tenantId, {
      workspaceId: req.body.workspaceId,
      name: req.body.name,
      description: req.body.description,
      definition: req.body.definition as FlowDefinition,
    });
    res.status(201).json({ flow });
  },
);

marketplaceRouter.get("/flows/:id", async (req: AuthedRequest, res: Response) => {
  res.json({ flow: await getFlow(req.auth!.tenantId, String(req.params.id)) });
});

marketplaceRouter.get("/flows/:id/runs", async (req: AuthedRequest, res: Response) => {
  res.json({ runs: await listFlowRuns(req.auth!.tenantId, String(req.params.id)) });
});

marketplaceRouter.delete(
  "/flows/:id",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    await deleteFlow(req.auth!.tenantId, String(req.params.id));
    res.json({ message: "Flow uninstalled." });
  },
);

const UpdateFlowSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  // Shape is validated in the service (assertValidDefinition) against the engine.
  definition: z.unknown().optional(),
});

marketplaceRouter.patch(
  "/flows/:id",
  requireRole(Role.ADMIN),
  validateBody(UpdateFlowSchema),
  async (req: AuthedRequest, res: Response) => {
    const flow = await updateFlow(req.auth!.tenantId, String(req.params.id), {
      name: req.body.name,
      description: req.body.description,
      definition: req.body.definition as FlowDefinition | undefined,
    });
    res.json({ flow });
  },
);

const RunSchema = z.object({ trigger: z.unknown().optional() });

marketplaceRouter.post(
  "/flows/:id/run",
  requireRole(Role.ADMIN),
  validateBody(RunSchema),
  async (req: AuthedRequest, res: Response) => {
    const run = await runFlowNow(req.auth!.tenantId, String(req.params.id), req.body.trigger ?? {});
    res.status(201).json({ run });
  },
);
