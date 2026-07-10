import { Router, Response } from "express";
import { ApprovalStatus, Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateBody, validateQuery } from "../middleware/error";
import {
  approveApproval,
  countPendingApprovals,
  listApprovals,
  rejectApproval,
} from "../services/approval.service";

/* ---------- /api/approvals (B6: human-in-the-loop) ---------- */

export const approvalsRouter = Router();
approvalsRouter.use(requireAuth);

const ListApprovalsSchema = z.object({
  status: z.enum(ApprovalStatus).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const RejectApprovalSchema = z.object({
  reason: z.string().trim().max(1000).optional(),
});

approvalsRouter.get(
  "/",
  validateQuery(ListApprovalsSchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof ListApprovalsSchema>;
    res.json(await listApprovals(req.auth!.tenantId, query));
  }
);

/** Lightweight — polled by the sidebar badge every 30s. */
approvalsRouter.get("/count", async (req: AuthedRequest, res: Response) => {
  res.json({ pending: await countPendingApprovals(req.auth!.tenantId) });
});

approvalsRouter.post(
  "/:id/approve",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    const approval = await approveApproval(
      req.auth!.tenantId,
      String(req.params.id),
      req.auth!.userId
    );
    res.json({ approval });
  }
);

approvalsRouter.post(
  "/:id/reject",
  requireRole(Role.ADMIN),
  validateBody(RejectApprovalSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof RejectApprovalSchema>;
    const approval = await rejectApproval(
      req.auth!.tenantId,
      String(req.params.id),
      req.auth!.userId,
      body.reason
    );
    res.json({ approval });
  }
);
