import { Router, Response } from "express";
import { z } from "zod";
import { Role } from "@prisma/client";
import {
  AuthedRequest,
  requireAuth,
  requireRole,
  setSessionCookie,
  signToken,
} from "../middleware/auth";
import { validateBody } from "../middleware/error";
import {
  acceptInvitation,
  createInvitation,
  inspectInvitation,
  listTeam,
  removeMember,
  resendInvitation,
  revokeInvitation,
  updateMemberRole,
} from "../services/invitation.service";
import { toPublicUser } from "../services/user.service";
import { recordAudit } from "../services/audit.service";

export const teamRouter = Router();

/* ---------- Public: accept an invitation (the invitee has no session) ---------- */

const AcceptSchema = z.object({
  token: z.string().min(1),
  name: z.string().trim().min(2, "Name must be at least 2 characters."),
  password: z.string().min(8, "Password must be at least 8 characters."),
});

teamRouter.post("/invitations/accept", validateBody(AcceptSchema), async (req, res) => {
  const user = await acceptInvitation(req.body.token, {
    name: req.body.name,
    password: req.body.password,
  });
  const token = signToken(user);
  setSessionCookie(res, token);
  res.status(201).json({ token, user: toPublicUser(user) });
});

/* ---------- Public: inspect an invitation (frames the signup screen) ---------- */

teamRouter.get("/invitations/inspect", async (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const invitation = await inspectInvitation(token);
  res.json(invitation);
});

/* ---------- Authenticated team management ---------- */

teamRouter.get("/", requireAuth, async (req: AuthedRequest, res: Response) => {
  const team = await listTeam(req.auth!.tenantId);
  res.json(team);
});

const InviteSchema = z.object({
  email: z.string().trim().email("A valid email is required."),
  role: z.enum([Role.ADMIN, Role.MEMBER]).default(Role.MEMBER),
});

teamRouter.post(
  "/invitations",
  requireAuth,
  requireRole(Role.ADMIN),
  validateBody(InviteSchema),
  async (req: AuthedRequest, res: Response) => {
    const invitation = await createInvitation({
      tenantId: req.auth!.tenantId,
      invitedById: req.auth!.userId,
      actorRole: req.auth!.role,
      email: req.body.email,
      role: req.body.role,
    });
    await recordAudit({
      tenantId: req.auth!.tenantId,
      actorUserId: req.auth!.userId,
      action: "member.invited",
      targetType: "invitation",
      targetLabel: req.body.email,
      metadata: { role: req.body.role },
    });
    res.status(201).json({ invitation });
  }
);

teamRouter.post(
  "/invitations/:id/resend",
  requireAuth,
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    const invitation = await resendInvitation(req.auth!.tenantId, String(req.params.id));
    res.json({ invitation });
  }
);

teamRouter.delete(
  "/invitations/:id",
  requireAuth,
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    await revokeInvitation(req.auth!.tenantId, String(req.params.id));
    await recordAudit({
      tenantId: req.auth!.tenantId,
      actorUserId: req.auth!.userId,
      action: "invitation.revoked",
      targetType: "invitation",
      targetId: String(req.params.id),
    });
    res.json({ message: "Invitation revoked." });
  }
);

const RoleSchema = z.object({
  role: z.enum([Role.OWNER, Role.ADMIN, Role.MEMBER]),
});

teamRouter.patch(
  "/members/:id/role",
  requireAuth,
  requireRole(Role.OWNER),
  validateBody(RoleSchema),
  async (req: AuthedRequest, res: Response) => {
    const member = await updateMemberRole(
      req.auth!.tenantId,
      String(req.params.id),
      req.body.role
    );
    await recordAudit({
      tenantId: req.auth!.tenantId,
      actorUserId: req.auth!.userId,
      action: "member.role_changed",
      targetType: "user",
      targetId: String(req.params.id),
      targetLabel: member.email,
      metadata: { role: req.body.role },
    });
    res.json({ member });
  }
);

teamRouter.delete(
  "/members/:id",
  requireAuth,
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    await removeMember(
      req.auth!.tenantId,
      { userId: req.auth!.userId, role: req.auth!.role },
      String(req.params.id)
    );
    await recordAudit({
      tenantId: req.auth!.tenantId,
      actorUserId: req.auth!.userId,
      action: "member.removed",
      targetType: "user",
      targetId: String(req.params.id),
    });
    res.json({ message: "Member removed." });
  }
);
