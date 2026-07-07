import { Router, Request, Response } from "express";
import { z } from "zod";
import { PlanTier, Role } from "@prisma/client";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { HttpError, validateBody } from "../middleware/error";
import { prisma } from "../prisma";
import {
  createCheckoutSession,
  createPortalSession,
  getBillingState,
  handleStripeWebhook,
  resyncSubscription,
} from "./billing.service";

export const billingRouter = Router();
billingRouter.use(requireAuth);

// Full billing + usage state for the Billing page (one round-trip).
billingRouter.get("/subscription", async (req: AuthedRequest, res: Response) => {
  res.json(await getBillingState(req.auth!.tenantId));
});

// Usage-only slice (same data source) for lighter polling.
billingRouter.get("/usage", async (req: AuthedRequest, res: Response) => {
  const state = await getBillingState(req.auth!.tenantId);
  res.json({ usage: state.usage, plan: state.plan, entitlements: state.entitlements });
});

const CheckoutSchema = z.object({ plan: z.enum(["PRO", "TEAM"]) });

billingRouter.post(
  "/checkout",
  requireRole(Role.OWNER),
  validateBody(CheckoutSchema),
  async (req: AuthedRequest, res: Response) => {
    const { plan } = req.body as z.infer<typeof CheckoutSchema>;
    const user = await prisma.user.findUnique({
      where: { id: req.auth!.userId },
      select: { email: true },
    });
    if (!user) throw new HttpError(404, "NOT_FOUND", "User not found.");
    const url = await createCheckoutSession(req.auth!.tenantId, user.email, plan as PlanTier);
    res.json({ url });
  }
);

billingRouter.post("/portal", requireRole(Role.OWNER), async (req: AuthedRequest, res: Response) => {
  res.json({ url: await createPortalSession(req.auth!.tenantId) });
});

// Pull the current subscription state straight from Stripe and sync the DB — a
// webhook-miss catch-up (handy in local dev where Stripe can't reach localhost).
billingRouter.post("/resync", requireRole(Role.OWNER), async (req: AuthedRequest, res: Response) => {
  res.json({ synced: await resyncSubscription(req.auth!.tenantId) });
});

/**
 * Stripe webhook. Mounted separately in app.ts with a RAW body parser BEFORE
 * express.json — signature verification needs the exact received bytes.
 */
export async function stripeWebhookHandler(req: Request, res: Response): Promise<void> {
  const header = req.headers["stripe-signature"];
  const signature = Array.isArray(header) ? header[0] : header;
  const result = await handleStripeWebhook(req.body as Buffer, signature);
  res.json(result);
}
