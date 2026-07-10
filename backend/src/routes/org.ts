import { Router, Response } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import { getOrg, updateOrg } from "../services/org.service";
import { exportAuditCsv, listAudit, recordAudit } from "../services/audit.service";
import { getSso, upsertSso } from "../services/sso.service";

export const orgRouter = Router();
orgRouter.use(requireAuth);

orgRouter.get("/", async (req: AuthedRequest, res: Response) => {
  res.json({ org: await getOrg(req.auth!.tenantId) });
});

const UpdateOrgSchema = z.object({
  name: z.string().trim().min(2).max(80),
});

// Renaming the organization is OWNER-only.
orgRouter.patch(
  "/",
  requireRole(Role.OWNER),
  validateBody(UpdateOrgSchema),
  async (req: AuthedRequest, res: Response) => {
    const before = await getOrg(req.auth!.tenantId);
    const org = await updateOrg(req.auth!.tenantId, { name: req.body.name });
    await recordAudit({
      tenantId: req.auth!.tenantId,
      actorUserId: req.auth!.userId,
      action: "org.renamed",
      targetType: "org",
      targetId: org.id,
      targetLabel: org.name,
      metadata: { from: before.name, to: org.name },
    });
    res.json({ org });
  }
);

// The audit log — governance actions across the tenant. ADMIN+ only.
orgRouter.get("/audit", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
  res.json(await listAudit(req.auth!.tenantId, { cursor, limit }));
});

// Full audit log as a CSV download (ADMIN+). The httpOnly session cookie rides
// the same-origin request (Next proxies /api → backend), so a plain link works.
orgRouter.get("/audit/export", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  const csv = await exportAuditCsv(req.auth!.tenantId);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="arken-audit-log.csv"');
  res.send(csv);
});

/* ---------- SSO configuration (Enterprise) ---------- */

orgRouter.get("/sso", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  res.json({ sso: await getSso(req.auth!.tenantId) });
});

const SsoSchema = z.object({
  domain: z
    .string()
    .trim()
    .min(3)
    .max(255)
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, "Enter a valid email domain (e.g. example.com)."),
  connectionId: z.string().trim().max(200).optional(),
  enabled: z.boolean(),
});

orgRouter.put(
  "/sso",
  requireRole(Role.OWNER),
  validateBody(SsoSchema),
  async (req: AuthedRequest, res: Response) => {
    const sso = await upsertSso(req.auth!.tenantId, req.body);
    await recordAudit({
      tenantId: req.auth!.tenantId,
      actorUserId: req.auth!.userId,
      action: "sso.configured",
      targetType: "sso",
      targetLabel: sso.domain ?? undefined,
      metadata: { enabled: sso.enabled },
    });
    res.json({ sso });
  }
);
