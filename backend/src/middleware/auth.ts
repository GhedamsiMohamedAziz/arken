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
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // matches JWT_EXPIRES_IN
export const SESSION_COOKIE = "session";

export function signToken(user: Pick<User, "id" | "tenantId" | "role">): string {
  return jwt.sign({ tenantId: user.tenantId, role: user.role }, config.JWT_SECRET, {
    subject: user.id,
    expiresIn: JWT_EXPIRES_IN,
  });
}

/** Cookie attributes shared by set + clear (must match for clearCookie to work). */
function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: !config.isDev, // HTTPS-only in production; plain http in dev
    sameSite: "lax" as const,
    path: "/",
  };
}

/** Issues the httpOnly session cookie carrying the JWT (7d, matches the token). */
export function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, { ...sessionCookieOptions(), maxAge: SESSION_MAX_AGE_MS });
}

/** Clears the session cookie (logout / account deletion). */
export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
}

/**
 * Verifies the session JWT and populates req.auth = { userId, tenantId, role }.
 * The token is read from the httpOnly `session` cookie first, then the
 * `Authorization: Bearer` header (legacy clients / API callers). tenantId is
 * ONLY ever read from the verified token — never from the request.
 */
export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const cookieToken =
    typeof req.cookies?.[SESSION_COOKIE] === "string" ? req.cookies[SESSION_COOKIE] : undefined;
  const token = cookieToken ?? bearer;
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
    // Transparent upgrade: a legacy client authenticating via Bearer with no
    // session cookie gets one set, so it can stop storing the token in JS.
    if (!cookieToken && bearer) setSessionCookie(res, bearer);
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
