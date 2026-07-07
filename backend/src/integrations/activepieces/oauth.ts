import { ApInstanceStatus } from "@prisma/client";
import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { HttpError } from "../../middleware/error";
import { decryptSecret } from "../../mcp/crypto";
import type { Connector } from "../connectors/catalog.service";
import { apBaseUrl } from "./instance";
import { apFetch } from "./apClient";
import { ACTIVEPIECES_SERVER_NAME } from "./service";

/**
 * "One-click" CLOUD_OAUTH2 helpers that replicate Activepieces' own connection
 * flow WITHOUT sending the user through the AP web UI. A tenant's dedicated AP
 * engine already speaks the two endpoints AP's frontend uses:
 *
 *   POST /api/v1/app-connections/oauth2/authorization-url  → { authorizationUrl, codeVerifier? }
 *   POST /api/v1/app-connections                           → creates the connection
 *
 * The predefined OAuth *client ids* live in AP Cloud's public registry
 * (https://secrets.activepieces.com/apps, keyed by both the full pieceName and
 * the short name), and every predefined app redirects back through
 * https://secrets.activepieces.com/redirect — which relays the authorization
 * `code` to the opener via postMessage. Arken drives that same handshake:
 *
 *   1. authorize-url  → build the provider consent URL (server side),
 *   2. browser popup  → user consents; secrets.activepieces.com posts `code`,
 *   3. oauth-complete → exchange `code` into a saved CLOUD_OAUTH2 connection.
 *
 * Secrets (session JWT, verifiers) are never logged and never returned to the
 * client.
 */

const SECRETS_BASE = "https://secrets.activepieces.com";
/** Every predefined (cloud) OAuth app authorizes against this fixed redirect. */
export const CLOUD_REDIRECT_URL = `${SECRETS_BASE}/redirect`;
const SECRETS_APPS_URL = `${SECRETS_BASE}/apps`;
const SECRETS_TIMEOUT_MS = 10_000;

/** Decrypted owner session for a tenant's dedicated AP engine. */
export interface ServiceSession {
  /** http://localhost:<hostPort> for the tenant's instance. */
  baseUrl: string;
  /** USER bearer JWT of the AP service account (never logged/returned). */
  token: string;
  /** AP project the connection is created under. */
  projectId: string;
}

export interface AuthorizeUrlResult {
  /** Provider consent URL to open in a popup. */
  authorizationUrl: string;
  /** PKCE verifier when the piece uses PKCE; kept server-side. */
  codeVerifier?: string;
}

/* ---------- error helpers --------------------------------------------------- */

function pickString(body: unknown, ...keys: string[]): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v) return v;
  }
  return undefined;
}

/** Turns an AP non-2xx JSON body into a clean HttpError (no secrets echoed). */
function apError(status: number, body: unknown, code: string, action: string): HttpError {
  const apCode = pickString(body, "code");
  return new HttpError(
    status >= 500 ? 502 : status,
    code,
    `Activepieces failed to ${action} (HTTP ${status}${apCode ? `, ${apCode}` : ""}).`
  );
}

/* ---------- session ---------------------------------------------------------- */

/**
 * Loads + decrypts the tenant's AP owner session. 404 when no engine exists,
 * 409 while it is still booting or before a session has been persisted.
 */
export async function getServiceSession(
  tenantId: string,
  workspaceId: string
): Promise<ServiceSession> {
  const row = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
  if (!row) {
    throw new HttpError(404, "AP_NOT_PROVISIONED", "No Activepieces engine has been provisioned yet.");
  }
  if (row.status !== ApInstanceStatus.RUNNING) {
    throw new HttpError(
      409,
      "AP_NOT_READY",
      `Activepieces engine is not ready yet (status ${row.status}).`
    );
  }

  const server = await prisma.mCPServer.findFirst({
    where: { tenantId, workspaceId, name: ACTIVEPIECES_SERVER_NAME },
  });
  const sessionEnc = (server?.config as Record<string, unknown> | null)?.apSessionEnc;
  if (typeof sessionEnc !== "string") {
    throw new HttpError(
      409,
      "AP_NO_SESSION",
      "Activepieces service session is not available yet; re-provision the engine."
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decryptSecret(sessionEnc));
  } catch {
    throw new HttpError(500, "AP_SESSION_CORRUPT", "Stored Activepieces service session could not be read.");
  }

  const token = pickString(parsed, "token");
  const projectId = pickString(parsed, "projectId") ?? row.projectId ?? undefined;
  if (!token || !projectId) {
    throw new HttpError(500, "AP_SESSION_INVALID", "Activepieces service session is incomplete.");
  }
  return { baseUrl: apBaseUrl(row.hostPort), token, projectId };
}

/* ---------- predefined client id -------------------------------------------- */

/**
 * Resolves the predefined cloud OAuth client id for a piece from AP Cloud's
 * public registry. The registry keys each app by BOTH its full pieceName
 * (`@activepieces/piece-slack`) and its short name (`slack`), so we try both.
 *
 * Returns null when the app simply has no predefined cloud OAuth app (caller
 * should surface a 424). Throws 424 when the registry itself is unreachable.
 */
export async function fetchPredefinedClientId(
  pieceName: string,
  shortName?: string
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SECRETS_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(SECRETS_APPS_URL, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError";
    throw new HttpError(
      424,
      "AP_PREDEFINED_UNAVAILABLE",
      timedOut
        ? "Predefined OAuth app registry timed out."
        : "Predefined OAuth app registry is unreachable."
    );
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new HttpError(
      424,
      "AP_PREDEFINED_UNAVAILABLE",
      `Predefined OAuth app registry returned HTTP ${res.status}.`
    );
  }

  let registry: Record<string, { clientId?: unknown }>;
  try {
    registry = (await res.json()) as Record<string, { clientId?: unknown }>;
  } catch {
    throw new HttpError(424, "AP_PREDEFINED_UNAVAILABLE", "Predefined OAuth app registry returned invalid JSON.");
  }

  const entry = registry[pieceName] ?? (shortName ? registry[shortName] : undefined);
  const clientId = entry?.clientId;
  return typeof clientId === "string" && clientId.length > 0 ? clientId : null;
}

/* ---------- authorization url ----------------------------------------------- */

/**
 * Asks the tenant's engine to build the provider consent URL for a CLOUD_OAUTH2
 * connection, exactly like AP's frontend does. Mirrors
 * appConnectionsApi.getOAuth2AuthorizationUrl → buildAuthorizationUrl.
 */
export async function buildAuthorizeUrl(
  session: ServiceSession,
  connector: Connector,
  clientId: string
): Promise<AuthorizeUrlResult> {
  const { status, ok, body } = await apFetch(
    session.baseUrl,
    "/api/v1/app-connections/oauth2/authorization-url",
    {
      method: "POST",
      jwt: session.token,
      body: {
        pieceName: connector.pieceName,
        pieceVersion: connector.version,
        projectId: session.projectId,
        clientId,
        redirectUrl: CLOUD_REDIRECT_URL,
        scopes: connector.oauth?.scopes ?? [],
        props: {},
      },
    }
  );

  if (!ok) throw apError(status, body, "AP_AUTHORIZE_URL_FAILED", "build the authorization url");

  const authorizationUrl = pickString(body, "authorizationUrl");
  if (!authorizationUrl) {
    throw new HttpError(502, "AP_AUTHORIZE_URL_FAILED", "Activepieces returned no authorization url.");
  }
  return { authorizationUrl, codeVerifier: pickString(body, "codeVerifier") };
}

/* ---------- create connection ----------------------------------------------- */

/**
 * Exchanges the returned `code` into a persisted CLOUD_OAUTH2 connection in the
 * tenant's engine. Body shape follows UpsertCloudOAuth2Request exactly. The
 * engine performs the token exchange (via secrets.activepieces.com) and stores
 * the tokens; we never see or return them.
 */
export async function createCloudConnection(
  session: ServiceSession,
  connector: Connector,
  clientId: string,
  code: string,
  opts: { codeVerifier?: string; displayName?: string } = {}
): Promise<{ displayName: string }> {
  const displayName = opts.displayName?.trim() || connector.displayName;
  const scope = (connector.oauth?.scopes ?? []).join(" ");

  const value: Record<string, unknown> = {
    type: "CLOUD_OAUTH2",
    client_id: clientId,
    code,
    scope,
    props: {},
  };
  if (opts.codeVerifier) value.code_challenge = opts.codeVerifier;

  const { status, ok, body } = await apFetch(session.baseUrl, "/api/v1/app-connections", {
    method: "POST",
    jwt: session.token,
    body: {
      externalId: `arken_${connector.name}`,
      displayName,
      pieceName: connector.pieceName,
      pieceVersion: connector.version,
      projectId: session.projectId,
      type: "CLOUD_OAUTH2",
      value,
    },
  });

  if (!ok) throw apError(status, body, "AP_CONNECTION_CREATE_FAILED", "save the connection");

  logger.info(
    { pieceName: connector.pieceName, projectId: session.projectId },
    "activepieces cloud connection created"
  );
  return { displayName };
}

/* ---------- short-lived PKCE verifier store --------------------------------- */

/**
 * secrets.activepieces.com relays only the `code` (not our state) to the popup
 * opener, so the PKCE verifier produced at authorize time can't round-trip
 * through the browser. We stash it server-side keyed by tenant+workspace+piece
 * with a 10-minute TTL and consume it at oauth-complete. Most CLOUD_OAUTH2 apps
 * (e.g. Slack) don't use PKCE, so the stored value is usually undefined.
 */
const VERIFIER_TTL_MS = 10 * 60 * 1000;
const pendingVerifiers = new Map<string, { codeVerifier?: string; expiresAt: number }>();

function verifierKey(tenantId: string, workspaceId: string, piece: string): string {
  return `${tenantId}:${workspaceId}:${piece}`;
}

/** Drops expired entries to keep the map from growing unbounded. */
function sweepVerifiers(now: number): void {
  for (const [key, entry] of pendingVerifiers) {
    if (entry.expiresAt <= now) pendingVerifiers.delete(key);
  }
}

export function stashCodeVerifier(
  tenantId: string,
  workspaceId: string,
  piece: string,
  codeVerifier?: string
): void {
  const now = Date.now();
  sweepVerifiers(now);
  pendingVerifiers.set(verifierKey(tenantId, workspaceId, piece), {
    codeVerifier,
    expiresAt: now + VERIFIER_TTL_MS,
  });
}

/** Consumes (and removes) the stashed verifier; undefined if none/expired. */
export function takeCodeVerifier(
  tenantId: string,
  workspaceId: string,
  piece: string
): string | undefined {
  const key = verifierKey(tenantId, workspaceId, piece);
  const entry = pendingVerifiers.get(key);
  pendingVerifiers.delete(key);
  if (!entry || entry.expiresAt <= Date.now()) return undefined;
  return entry.codeVerifier;
}
