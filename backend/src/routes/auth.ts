import { Router, Response } from "express";
import { mkdirSync } from "fs";
import multer from "multer";
import { z } from "zod";
import { config } from "../config";
import {
  AuthedRequest,
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
  signToken,
} from "../middleware/auth";
import { validateBody } from "../middleware/error";
import {
  changePassword,
  createResetToken,
  deleteAccount,
  findUserByEmail,
  getUser,
  loginUser,
  registerUser,
  resendVerification,
  resetPassword,
  setUserImage,
  toPublicUser,
  updatePreferences,
  updateProfile,
  verifyEmail,
  verifyEmailChange,
} from "../services/user.service";
import { buildSsoAuthorization, lookupSsoByEmail } from "../services/sso.service";

export const authRouter = Router();

const RegisterSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters."),
  email: z.string().trim().email("A valid email is required."),
  password: z.string().min(8, "Password must be at least 8 characters."),
  organization: z.string().trim().max(100).optional(),
});

authRouter.post("/register", validateBody(RegisterSchema), async (req, res) => {
  const user = await registerUser(req.body);
  const token = signToken(user);
  setSessionCookie(res, token);
  // Token is still returned for backward compatibility (legacy/API clients);
  // browser sessions ride the httpOnly cookie set above.
  res.status(201).json({ token, user: toPublicUser(user) });
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

authRouter.post("/login", validateBody(LoginSchema), async (req, res) => {
  const user = await loginUser(req.body.email, req.body.password);
  const token = signToken(user);
  setSessionCookie(res, token);
  res.json({ token, user: toPublicUser(user) });
});

// Clears the session cookie. Idempotent and safe without a valid session, so
// signing out always succeeds even if the token already expired.
authRouter.post("/logout", (_req, res) => {
  clearSessionCookie(res);
  res.json({ message: "Signed out." });
});

/* ---------- SSO sign-in (Enterprise, via WorkOS) ---------- */

// Public probe: does this email's domain use SSO? Drives the login UX.
authRouter.get("/sso/lookup", async (req, res) => {
  const email = typeof req.query.email === "string" ? req.query.email : "";
  res.json(await lookupSsoByEmail(email));
});

// Redirects to the org's IdP (via WorkOS), or 503 with a clear reason when the
// domain has no enabled SSO or the WorkOS provider isn't configured yet.
authRouter.get("/sso/authorize", async (req, res) => {
  const domain = typeof req.query.domain === "string" ? req.query.domain : "";
  const auth = await buildSsoAuthorization(domain);
  if (!auth.ok) {
    res.status(503).json({ error: { code: "SSO_UNAVAILABLE", message: auth.reason } });
    return;
  }
  res.redirect(auth.url!);
});

// IdP callback. With WorkOS credentials the code is exchanged for the user
// profile, the user is found/provisioned, a session cookie is set, and we land
// on /dashboard — that exchange is the one step that requires live WorkOS creds
// (+ the WorkOS SDK). Until then we return to the login page with a clear note.
authRouter.get("/sso/callback", (req, res) => {
  const base = config.corsOrigins[0] ?? "http://localhost:3000";
  const note = config.ssoProviderConfigured
    ? "SSO sign-in completion requires the WorkOS integration step."
    : "SSO is not configured yet.";
  const error = typeof req.query.error === "string" ? req.query.error : note;
  res.redirect(`${base}/login?sso_error=${encodeURIComponent(error)}`);
});

const ForgotSchema = z.object({ email: z.string().trim().email() });

authRouter.post("/forgot-password", validateBody(ForgotSchema), async (req, res) => {
  // Always respond success so the endpoint doesn't leak which emails exist.
  const user = await findUserByEmail(req.body.email);
  if (user) {
    // Persists a one-time token (1 h) and emails the reset link (the DEV
    // transport logs the link when no email provider is configured).
    await createResetToken(user.email);
  }
  res.json({ message: "If an account exists for that email, a reset link has been sent." });
});

const ResetSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8),
});

authRouter.post("/reset-password", validateBody(ResetSchema), async (req, res) => {
  await resetPassword(req.body.token, req.body.password);
  res.json({ message: "Password updated. You can now sign in." });
});

const VerifyTokenSchema = z.object({ token: z.string().min(1) });

// Signup verification — public (the user isn't necessarily signed in when they
// click the link). Returns the updated public user.
authRouter.post("/verify-email", validateBody(VerifyTokenSchema), async (req, res) => {
  const user = await verifyEmail(req.body.token);
  res.json({ user: toPublicUser(user) });
});

// Email-change confirmation — public. Applies the pending address and returns
// the updated public user.
authRouter.post("/verify-email-change", validateBody(VerifyTokenSchema), async (req, res) => {
  const user = await verifyEmailChange(req.body.token);
  res.json({ user: toPublicUser(user) });
});

// Re-send a signup verification link for the signed-in user. Neutral response
// so it reveals nothing when the account is already verified.
authRouter.post(
  "/resend-verification",
  requireAuth,
  async (req: AuthedRequest, res: Response) => {
    await resendVerification(req.auth!.userId, req.auth!.tenantId);
    res.json({ message: "If your email is unverified, a new verification link has been sent." });
  }
);

authRouter.get("/me", requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = await getUser(req.auth!.userId, req.auth!.tenantId);
  res.json({ user: toPublicUser(user) });
});

const ProfileSchema = z.object({
  name: z.string().trim().min(2).optional(),
  email: z.string().trim().email().optional(),
  title: z.string().max(100).optional(),
  bio: z.string().max(500).optional(),
});

authRouter.patch(
  "/me",
  requireAuth,
  validateBody(ProfileSchema),
  async (req: AuthedRequest, res: Response) => {
    const user = await updateProfile(req.auth!.userId, req.auth!.tenantId, req.body);
    res.json({ user: toPublicUser(user) });
  }
);

const PreferencesSchema = z.object({
  emailNotifications: z.boolean().optional(),
  productUpdates: z.boolean().optional(),
  weeklyDigest: z.boolean().optional(),
});

authRouter.patch(
  "/me/preferences",
  requireAuth,
  validateBody(PreferencesSchema),
  async (req: AuthedRequest, res: Response) => {
    const user = await updatePreferences(req.auth!.userId, req.auth!.tenantId, req.body);
    res.json({ user: toPublicUser(user) });
  }
);

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8),
});

authRouter.post(
  "/change-password",
  requireAuth,
  validateBody(ChangePasswordSchema),
  async (req: AuthedRequest, res: Response) => {
    await changePassword(
      req.auth!.userId,
      req.auth!.tenantId,
      req.body.currentPassword,
      req.body.newPassword
    );
    res.json({ message: "Password updated." });
  }
);

authRouter.delete("/me", requireAuth, async (req: AuthedRequest, res: Response) => {
  await deleteAccount(req.auth!.userId, req.auth!.tenantId);
  clearSessionCookie(res);
  res.json({ message: "Account deleted." });
});

/* ---------- Profile images ---------- */

mkdirSync(config.UPLOADS_DIR, { recursive: true });

const IMAGE_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, config.UPLOADS_DIR),
    filename: (req, file, cb) => {
      const userId = (req as AuthedRequest).auth?.userId ?? "anon";
      cb(null, `${userId}-${Date.now()}${IMAGE_EXT[file.mimetype]}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (IMAGE_EXT[file.mimetype]) cb(null, true);
    else cb(new Error("UNSUPPORTED_IMAGE_TYPE"));
  },
});

for (const kind of ["avatar", "cover"] as const) {
  const field = kind === "avatar" ? ("avatarUrl" as const) : ("coverUrl" as const);

  authRouter.post(
    `/me/${kind}`,
    requireAuth,
    upload.single("file"),
    async (req: AuthedRequest, res: Response) => {
      if (!req.file) {
        res.status(400).json({
          error: { code: "UPLOAD_ERROR", message: "An image file is required." },
        });
        return;
      }
      const user = await setUserImage(
        req.auth!.userId,
        req.auth!.tenantId,
        field,
        `/api/uploads/${req.file.filename}`
      );
      res.json({ user: toPublicUser(user) });
    }
  );

  authRouter.delete(
    `/me/${kind}`,
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      const user = await setUserImage(req.auth!.userId, req.auth!.tenantId, field, "");
      res.json({ user: toPublicUser(user) });
    }
  );
}
