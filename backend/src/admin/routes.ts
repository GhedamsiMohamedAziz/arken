import { Router, Response, NextFunction } from "express";
import { TriggerRunStatus, TriggerType } from "@prisma/client";
import { z } from "zod";
import { config } from "../config";
import { prisma } from "../prisma";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { validateBody, validateQuery } from "../middleware/error";
import {
  createModelPricing,
  getTriggerRunDetail,
  listModelPricing,
  listTriggerRuns,
  lookupTenants,
  lookupWorkspaces,
  updateModelPricing,
} from "./admin.service";

/**
 * Platform-admin guard: the authenticated user's email must be listed in
 * PLATFORM_ADMIN_EMAILS. 403 (not 404) — the route's existence is not a
 * secret, the data is cross-tenant and operator-only.
 */
async function requirePlatformAdmin(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const user = await prisma.user.findFirst({
    where: { id: req.auth!.userId, tenantId: req.auth!.tenantId },
    select: { email: true },
  });
  if (!user || !config.platformAdminEmails.includes(user.email.toLowerCase())) {
    res.status(403).json({
      error: { code: "FORBIDDEN", message: "Platform admin access required." },
    });
    return;
  }
  next();
}

export const adminRouter = Router();
adminRouter.use(requireAuth);
adminRouter.use((req, res, next) => void requirePlatformAdmin(req as AuthedRequest, res, next));

const StatusAlias: Record<string, TriggerRunStatus> = {
  running: TriggerRunStatus.RUNNING,
  pending: TriggerRunStatus.PENDING,
  success: TriggerRunStatus.SUCCESS,
  failed: TriggerRunStatus.FAILED,
  cancelled: TriggerRunStatus.CANCELLED,
};

const ListQuerySchema = z.object({
  status: z
    .string()
    .transform((v) => v.toLowerCase())
    .pipe(z.enum(Object.keys(StatusAlias) as [string, ...string[]]))
    .optional(),
  tenantId: z.string().optional(),
  workspaceId: z.string().optional(),
  triggerType: z
    .string()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(TriggerType))
    .optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/** GET /api/admin/triggerdev/runs — cross-tenant list with filters. */
adminRouter.get(
  "/triggerdev/runs",
  validateQuery(ListQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof ListQuerySchema>;
    res.json(
      await listTriggerRuns({
        status: query.status ? StatusAlias[query.status] : undefined,
        tenantId: query.tenantId,
        workspaceId: query.workspaceId,
        triggerType: query.triggerType as TriggerType | undefined,
        from: query.from,
        to: query.to,
        cursor: query.cursor,
        limit: query.limit,
      })
    );
  }
);

/** GET /api/admin/triggerdev/runs/:id — timeline, logs, MCP calls, trace. */
adminRouter.get("/triggerdev/runs/:id", async (req: AuthedRequest, res: Response) => {
  res.json(await getTriggerRunDetail(String(req.params.id)));
});

/* ---------- Tenant / workspace lookup (searchable filters) ---------- */

const LookupQuerySchema = z.object({
  q: z.string().max(200).optional().default(""),
});

/** GET /api/admin/lookup/tenants?q= — [{ id, label }] by name (contains). */
adminRouter.get(
  "/lookup/tenants",
  validateQuery(LookupQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof LookupQuerySchema>;
    res.json({ results: await lookupTenants(query.q) });
  }
);

/** GET /api/admin/lookup/workspaces?q= — [{ id, label }] by name (contains). */
adminRouter.get(
  "/lookup/workspaces",
  validateQuery(LookupQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof LookupQuerySchema>;
    res.json({ results: await lookupWorkspaces(query.q) });
  }
);

/* ---------- Model catalog (ModelPricing) ---------- */

const ModelCreateSchema = z.object({
  model: z.string().min(1).max(200).transform((s) => s.trim()),
  provider: z.enum(["anthropic", "openai"]),
  inputPerMTokUsd: z.number().min(0).max(1_000_000),
  outputPerMTokUsd: z.number().min(0).max(1_000_000),
  enabled: z.boolean().default(true),
});

const ModelUpdateSchema = z
  .object({
    provider: z.enum(["anthropic", "openai"]).optional(),
    inputPerMTokUsd: z.number().min(0).max(1_000_000).optional(),
    outputPerMTokUsd: z.number().min(0).max(1_000_000).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: "At least one field is required.",
  });

/** GET /api/admin/models — full catalog, disabled models included. */
adminRouter.get("/models", async (_req: AuthedRequest, res: Response) => {
  res.json({ models: await listModelPricing() });
});

/** POST /api/admin/models — add a model to the catalog. */
adminRouter.post(
  "/models",
  validateBody(ModelCreateSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof ModelCreateSchema>;
    res.status(201).json({ model: await createModelPricing(body) });
  }
);

/** PATCH /api/admin/models/:id — edit pricing / provider / enabled. */
adminRouter.patch(
  "/models/:id",
  validateBody(ModelUpdateSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof ModelUpdateSchema>;
    res.json({ model: await updateModelPricing(String(req.params.id), body) });
  }
);
