import { NextFunction, Request, Response } from "express";
import { ZodError, ZodType } from "zod";
import multer from "multer";
import { logger } from "../logger";
import { ProviderError } from "../llm/provider";

/** Application error carried through Express to the error middleware. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const notFound = () => new HttpError(404, "NOT_FOUND", "Resource not found");

/** Validates req.body against a Zod schema; replaces body with the parsed value. */
export function validateBody(schema: ZodType) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body);
    if (!result.success) return next(result.error);
    req.body = result.data;
    next();
  };
}

/** Validates req.query against a Zod schema; stores result on res.locals.query. */
export function validateQuery(schema: ZodType) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.query);
    if (!result.success) return next(result.error);
    res.locals.query = result.data;
    next();
  };
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ZodError) {
    res.status(422).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        fields: err.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
    });
    return;
  }

  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }

  if (err instanceof ProviderError) {
    // Surface the provider's own message (e.g. billing, rate limits) so run
    // errors are actionable instead of an opaque 500.
    let message = err.message;
    try {
      const parsed = JSON.parse(err.message);
      message = parsed?.error?.message ?? message;
    } catch {
      // Raw text — keep as is.
    }
    logger.warn({ provider: err.provider, status: err.status, message }, "provider error");
    res.status(502).json({
      error: { code: "PROVIDER_ERROR", message: `${err.provider}: ${message}` },
    });
    return;
  }

  if (err instanceof multer.MulterError) {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "Image must be smaller than 8 MB."
        : "Upload failed. Please try again.";
    res.status(400).json({ error: { code: "UPLOAD_ERROR", message } });
    return;
  }

  if (err instanceof Error && err.message === "UNSUPPORTED_IMAGE_TYPE") {
    res.status(400).json({
      error: {
        code: "UPLOAD_ERROR",
        message: "Only JPEG, PNG, WebP or GIF images are allowed.",
      },
    });
    return;
  }

  logger.error({ err, path: req.path }, "unhandled error");
  res.status(500).json({ error: { code: "INTERNAL", message: "Internal server error." } });
}
