import { Router, Response } from "express";
import { mkdirSync } from "fs";
import multer from "multer";
import { z } from "zod";
import { config } from "../config";
import { logger } from "../logger";
import { AuthedRequest, requireAuth, signToken } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import {
  changePassword,
  createResetToken,
  deleteAccount,
  findUserByEmail,
  getUser,
  loginUser,
  registerUser,
  resetPassword,
  setUserImage,
  toPublicUser,
  updatePreferences,
  updateProfile,
} from "../services/user.service";

export const authRouter = Router();

const RegisterSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters."),
  email: z.string().trim().email("A valid email is required."),
  password: z.string().min(8, "Password must be at least 8 characters."),
  organization: z.string().trim().max(100).optional(),
});

authRouter.post("/register", validateBody(RegisterSchema), async (req, res) => {
  const user = await registerUser(req.body);
  res.status(201).json({ token: signToken(user), user: toPublicUser(user) });
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

authRouter.post("/login", validateBody(LoginSchema), async (req, res) => {
  const user = await loginUser(req.body.email, req.body.password);
  res.json({ token: signToken(user), user: toPublicUser(user) });
});

const ForgotSchema = z.object({ email: z.string().trim().email() });

authRouter.post("/forgot-password", validateBody(ForgotSchema), async (req, res) => {
  // Always respond success so the endpoint doesn't leak which emails exist.
  const user = await findUserByEmail(req.body.email);
  if (user) {
    const token = createResetToken(user.email);
    logger.info(
      `[dev] Password reset link: http://localhost:3000/reset-password?token=${token}`
    );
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
