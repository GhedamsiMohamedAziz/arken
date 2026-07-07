import { Router, Response } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth";
import { notFound } from "../../middleware/error";
import { categories, get, list } from "./catalog.service";

/* ---------- /api/connectors — native app connector catalog ---------- */

export const connectorsRouter = Router();
connectorsRouter.use(requireAuth);

const ListQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(60).optional(),
  authType: z
    .enum(["OAUTH2", "SECRET_TEXT", "CUSTOM_AUTH", "BASIC_AUTH", "NONE"])
    .optional(),
  limit: z.coerce.number().int().min(1).max(120).default(60),
  offset: z.coerce.number().int().min(0).default(0),
});

connectorsRouter.get("/", (req: AuthedRequest, res: Response) => {
  const parsed = ListQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(422).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        fields: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
    });
    return;
  }
  const { items, total } = list(parsed.data);
  res.json({ items, total, categories: categories() });
});

connectorsRouter.get("/:name", (req: AuthedRequest, res: Response, next) => {
  const connector = get(String(req.params.name));
  if (!connector) return next(notFound());
  res.json({ connector });
});
