import { HttpError } from "../../middleware/error";
import { logger } from "../../logger";

/**
 * REST client for the SERVICE ACCOUNT of a *single* Activepieces CE instance.
 *
 * Every call takes an explicit `baseUrl` — there is no global AP endpoint here,
 * because Arken runs one dedicated instance PER TENANT. This module only knows
 * how to talk to whichever instance it is pointed at.
 *
 * Secrets (passwords, JWTs, MCP tokens) are NEVER logged. Non-2xx responses are
 * turned into `HttpError`s with the AP error code when we can parse one.
 *
 * Endpoints (Activepieces CE, /api/v1):
 *   POST /authentication/sign-up               → first sign-up on a fresh CE
 *                                                 instance creates the auto-
 *                                                 verified platform owner
 *   POST /authentication/sign-in               → { token, projectId? }
 *   GET  /users/me                             → current user (projectId hint)
 *   POST /projects/:projectId/mcp-server/token → { token|mcpToken, mcpServerUrl? }
 */

const TIMEOUT_MS = 15_000;

/** Raised by signUp when the owner already exists → caller should sign in. */
export class ApEmailTakenError extends Error {
  constructor(message = "Activepieces account already exists") {
    super(message);
    this.name = "ApEmailTakenError";
  }
}

export interface ApAuthResult {
  /** Bearer JWT for subsequent authenticated calls. */
  token: string;
  /** Default project id, when the auth response carries one. */
  projectId?: string;
}

export interface ApMcpToken {
  /** The MCP bearer token to register with ensureActivepiecesServer. */
  token: string;
  /** Fully-qualified MCP endpoint, when AP returns one. */
  mcpServerUrl?: string;
}

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

/** Low-level JSON fetch with a hard timeout. Returns parsed body + status. */
export async function apFetch(
  baseUrl: string,
  path: string,
  init: { method: string; jwt?: string; body?: unknown }
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers: Record<string, string> = { accept: "application/json" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.jwt) headers.authorization = `Bearer ${init.jwt}`;

  let res: Response;
  try {
    res = await fetch(`${trimBase(baseUrl)}${path}`, {
      method: init.method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new HttpError(504, "AP_TIMEOUT", `Activepieces ${path} timed out after ${TIMEOUT_MS}ms.`);
    }
    throw new HttpError(502, "AP_UNREACHABLE", `Activepieces ${path} failed: ${errMsg(err)}`);
  } finally {
    clearTimeout(timer);
  }

  const raw = await res.text();
  let body: unknown = null;
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
  }
  return { status: res.status, ok: res.ok, body };
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Extracts the AP error code (e.g. EXISTING_USER) from a parsed error body. */
function apErrorCode(body: unknown): string | null {
  if (body && typeof body === "object") {
    const code = (body as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return null;
}

function pickString(obj: unknown, ...keys: string[]): string | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v) return v;
  }
  return undefined;
}

/** Some AP responses wrap the payload in a `{ data: … }` envelope. */
function unwrap(body: unknown): unknown {
  return body && typeof body === "object" && "data" in (body as Record<string, unknown>)
    ? (body as { data: unknown }).data
    : body;
}

function authOf(body: unknown): ApAuthResult {
  const token = pickString(body, "token");
  if (!token) {
    throw new HttpError(502, "AP_AUTH_ERROR", "Activepieces auth response had no token.");
  }
  return { token, projectId: pickString(body, "projectId") };
}

/**
 * Creates the platform owner on a FRESH CE instance. On a fresh instance this
 * succeeds and the account is auto-verified (no SMTP in CE). If the email is
 * already taken, throws {@link ApEmailTakenError} so the caller can sign in.
 */
export async function signUp(args: {
  baseUrl: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
}): Promise<ApAuthResult> {
  const { status, ok, body } = await apFetch(args.baseUrl, "/api/v1/authentication/sign-up", {
    method: "POST",
    body: {
      email: args.email,
      password: args.password,
      firstName: args.firstName,
      lastName: args.lastName,
      trackEvents: false,
      newsLetter: false,
    },
  });

  if (ok) return authOf(body);

  const code = apErrorCode(body);
  // Once an owner exists, AP closes sign-up: 409 EXISTING_USER for the same
  // email, or INVITATION_ONLY_SIGN_UP for any new email. On a re-provision of
  // an instance we already own, both mean "switch to sign-in with the stored
  // service credentials".
  if (
    status === 409 ||
    code === "EXISTING_USER" ||
    code === "EMAIL_IS_NOT_VERIFIED" ||
    code === "INVITATION_ONLY_SIGN_UP"
  ) {
    throw new ApEmailTakenError();
  }
  throw new HttpError(
    502,
    "AP_SIGNUP_FAILED",
    `Activepieces sign-up failed (HTTP ${status}${code ? `, ${code}` : ""}).`
  );
}

/** Authenticates an existing service account → { token, projectId? }. */
export async function signIn(args: {
  baseUrl: string;
  email: string;
  password: string;
}): Promise<ApAuthResult> {
  const { status, ok, body } = await apFetch(args.baseUrl, "/api/v1/authentication/sign-in", {
    method: "POST",
    body: { email: args.email, password: args.password },
  });
  if (!ok) {
    const code = apErrorCode(body);
    throw new HttpError(
      status === 401 ? 401 : 502,
      "AP_SIGNIN_FAILED",
      `Activepieces sign-in failed (HTTP ${status}${code ? `, ${code}` : ""}).`
    );
  }
  return authOf(body);
}

/**
 * Completes onboarding for a fresh Community owner. On CE a first sign-up
 * returns an ONBOARDING token with no project (getPreferredPlatformId is always
 * null); creating the platform+project via POST /platforms is the one-shot that
 * returns a real USER token scoped to the new project. Must be called with the
 * ONBOARDING token; it invalidates that token and returns { token, projectId }.
 */
export async function createPlatform(args: {
  baseUrl: string;
  jwt: string;
  name: string;
}): Promise<ApAuthResult> {
  const { status, ok, body } = await apFetch(args.baseUrl, "/api/v1/platforms", {
    method: "POST",
    jwt: args.jwt,
    body: { name: args.name },
  });
  if (!ok) {
    const code = apErrorCode(body);
    throw new HttpError(
      502,
      "AP_ONBOARDING_FAILED",
      `Activepieces platform creation failed (HTTP ${status}${code ? `, ${code}` : ""}).`
    );
  }
  return authOf(body);
}

/**
 * Resolves the project id to mint an MCP token for. Prefers the value carried by
 * the sign-in/up response (`hint`), falling back to GET /users/me.
 */
export async function resolveProjectId(
  baseUrl: string,
  jwt: string,
  hint?: string
): Promise<string> {
  if (hint) return hint;
  const { ok, body, status } = await apFetch(baseUrl, "/api/v1/users/me", {
    method: "GET",
    jwt,
  });
  if (!ok) {
    throw new HttpError(502, "AP_PROJECT_LOOKUP_FAILED", `Activepieces /users/me returned HTTP ${status}.`);
  }
  const projectId = pickString(body, "projectId", "defaultProjectId");
  if (!projectId) {
    throw new HttpError(
      502,
      "AP_PROJECT_LOOKUP_FAILED",
      "Could not resolve an Activepieces project id for the service account."
    );
  }
  return projectId;
}

/**
 * Mints (or rotates) the project's MCP-server bearer token. Tolerant of the
 * `token` / `mcpToken` shapes and an optional nested `data` envelope.
 */
export async function mintMcpToken(args: {
  baseUrl: string;
  jwt: string;
  projectId: string;
}): Promise<ApMcpToken> {
  const project = encodeURIComponent(args.projectId);
  // 0.86.x issues a proper MCP OAuth bearer (the one the /mcp Streamable-HTTP
  // endpoint accepts) via POST /mcp-server/token → { mcpToken, mcpServerUrl }.
  const mint = await apFetch(args.baseUrl, `/api/v1/projects/${project}/mcp-server/token`, {
    method: "POST",
    jwt: args.jwt,
    body: {},
  });
  if (mint.ok) {
    const env = unwrap(mint.body);
    const token = pickString(env, "mcpToken", "token");
    if (token) {
      logger.info({ baseUrl: trimBase(args.baseUrl) }, "minted activepieces mcp token");
      return { token, mcpServerUrl: pickString(env, "mcpServerUrl", "url", "serverUrl") };
    }
  } else if (mint.status !== 404) {
    throw new HttpError(502, "AP_MCP_TOKEN_FAILED", `Activepieces MCP token mint returned HTTP ${mint.status}.`);
  }

  // Fallback for older images (pre-0.86) that lack /token: read the server's
  // static token via GET.
  const { ok, body, status } = await apFetch(args.baseUrl, `/api/v1/projects/${project}/mcp-server`, {
    method: "GET",
    jwt: args.jwt,
  });
  if (!ok) {
    throw new HttpError(502, "AP_MCP_TOKEN_FAILED", `Activepieces MCP server lookup returned HTTP ${status}.`);
  }
  const env = unwrap(body);
  const token = pickString(env, "mcpToken", "token");
  if (!token) {
    throw new HttpError(502, "AP_MCP_TOKEN_FAILED", "Activepieces MCP token response had no token.");
  }
  logger.info({ baseUrl: trimBase(args.baseUrl) }, "read activepieces mcp token");
  return { token, mcpServerUrl: pickString(env, "mcpServerUrl", "url", "serverUrl") };
}
