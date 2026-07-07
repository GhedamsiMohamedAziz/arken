import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { Role, User } from "@prisma/client";
import { config } from "../config";

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: Role;
}

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

const JWT_EXPIRES_IN = "7d";

export function signToken(user: Pick<User, "id" | "tenantId" | "role">): string {
  return jwt.sign({ tenantId: user.tenantId, role: user.role }, config.JWT_SECRET, {
    subject: user.id,
    expiresIn: JWT_EXPIRES_IN,
  });
}

/**
 * Verifies the Bearer JWT and populates req.auth = { userId, tenantId, role }.
 * tenantId is ONLY ever read from the verified token — never from the request.
 */
export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  if (!token) {
    res.status(401).json({
      error: { code: "UNAUTHORIZED", message: "Authentication required." },
    });
    return;
  }
  try {
    const payload = jwt.verify(token, config.JWT_SECRET);
    if (
      typeof payload === "string" ||
      typeof payload.sub !== "string" ||
      typeof payload.tenantId !== "string" ||
      typeof payload.role !== "string"
    ) {
      throw new Error("malformed token payload");
    }
    req.auth = {
      userId: payload.sub,
      tenantId: payload.tenantId,
      role: payload.role as Role,
    };
    next();
  } catch {
    res.status(401).json({
      error: { code: "UNAUTHORIZED", message: "Invalid or expired session." },
    });
  }
}

/* ---------- RBAC ---------- */

const ROLE_RANK: Record<Role, number> = {
  [Role.MEMBER]: 0,
  [Role.ADMIN]: 1,
  [Role.OWNER]: 2,
};

/**
 * Role gate — mount AFTER requireAuth. Hierarchy: OWNER > ADMIN > MEMBER.
 * Responds 403 FORBIDDEN when the authenticated user's role is below `minRole`.
 */
export function requireRole(minRole: Role) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const role = req.auth?.role;
    const rank = role !== undefined ? ROLE_RANK[role] : undefined;
    if (rank === undefined || rank < ROLE_RANK[minRole]) {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: `This action requires the ${minRole} role${minRole === Role.OWNER ? "" : " or higher"}.`,
        },
      });
      return;
    }
    next();
  };
}
