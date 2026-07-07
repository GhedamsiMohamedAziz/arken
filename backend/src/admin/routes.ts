import { Router, Response, NextFunction } from "express";
import { TriggerRunStatus, TriggerType } from "@prisma/client";
import { z } from "zod";
import { config } from "../config";
import { prisma } from "../prisma";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { validateQuery } from "../middleware/error";
import { getTriggerRunDetail, listTriggerRuns } from "./admin.service";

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
