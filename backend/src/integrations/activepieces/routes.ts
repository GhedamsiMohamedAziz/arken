import { Router, Response } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../../middleware/auth";
import { HttpError, validateBody } from "../../middleware/error";
import { config } from "../../config";
import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { getWorkspace } from "../../services/workspace.service";
import { decryptSecret } from "../../mcp/crypto";
import { discoveredToolsOf } from "../../mcp/mcp.service";
import { ensureActivepiecesServer, ACTIVEPIECES_SERVER_NAME } from "./service";
import { provisionTenantActivepieces } from "./bootstrap";
import { apBaseUrl } from "./instance";
import { listTenantConnections } from "./connections";
import { get as getConnector } from "../connectors/catalog.service";
import {
  CLOUD_REDIRECT_URL,
  buildAuthorizeUrl,
  createCloudConnection,
  fetchPredefinedClientId,
  getServiceSession,
  stashCodeVerifier,
  takeCodeVerifier,
} from "./oauth";

/**
 * Workspace-scoped Activepieces integration endpoint. Mounted alongside the
 * other /api/workspaces routes WITHOUT touching their existing gates.
 *
 *   POST /api/workspaces/:id/integrations/activepieces   (ADMIN)
 */
export const workspaceIntegrationsRouter = Router();
workspaceIntegrationsRouter.use(requireAuth);

const ActivepiecesBody = z.object({
  baseUrl: z.string().url().optional(),
  token: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  toolFilter: z.string().optional(),
  discover: z.boolean().optional(),
});

workspaceIntegrationsRouter.post(
  "/:id/integrations/activepieces",
  requireRole(Role.ADMIN),
  validateBody(ActivepiecesBody),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof ActivepiecesBody>;
    const { server, tools } = await ensureActivepiecesServer(
      req.auth!.tenantId,
      String(req.params.id),
      body
    );
    res.status(201).json({ server, tools });
  }
);

/* ---------- Per-tenant provisioning (dedicated container) ------------------- */

// Guards against firing a second provisioning pipeline for a tenant while one is
// already running in this process.
const inFlight = new Set<string>();

async function toolsCountFor(tenantId: string, workspaceId: string): Promise<number> {
  const server = await prisma.mCPServer.findFirst({
    where: { tenantId, workspaceId, name: ACTIVEPIECES_SERVER_NAME },
  });
  return server ? discoveredToolsOf(server).length : 0;
}

/**
 * POST /api/workspaces/:id/integrations/activepieces/provision  (ADMIN)
 *
 * Kicks off the (slow: container boot) provisioning pipeline in the background
 * and returns 202 immediately with the current status. Poll the status endpoint
 * for progress. No secrets are ever returned.
 */
workspaceIntegrationsRouter.post(
  "/:id/integrations/activepieces/provision",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    if (!config.activepiecesProvisionEnabled) {
      throw new HttpError(
        503,
        "AP_PROVISION_DISABLED",
        "Activepieces provisioning is disabled (set ACTIVEPIECES_PROVISION_ENABLED=true)."
      );
    }
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    // Validates tenant ownership of the workspace (throws 404 otherwise).
    await getWorkspace(tenantId, workspaceId);

    const existing = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });

    if (!inFlight.has(tenantId)) {
      inFlight.add(tenantId);
      void provisionTenantActivepieces(tenantId, workspaceId)
        .catch((err) => logger.error({ err, tenantId }, "activepieces provisioning crashed"))
        .finally(() => inFlight.delete(tenantId));
    }

    res.status(202).json({ status: existing?.status ?? "PENDING" });
  }
);

/**
 * GET /api/workspaces/:id/integrations/activepieces/status  (ADMIN)
 * → { status, toolsCount, baseUrl?, lastError? }. No secrets.
 */
workspaceIntegrationsRouter.get(
  "/:id/integrations/activepieces/status",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    await getWorkspace(tenantId, workspaceId);

    const row = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
    if (!row) {
      res.json({ status: "NONE", toolsCount: 0 });
      return;
    }
    res.json({
      status: inFlight.has(tenantId) && row.status !== "RUNNING" ? "PENDING" : row.status,
      toolsCount: await toolsCountFor(tenantId, workspaceId),
      baseUrl: apBaseUrl(row.hostPort),
      lastError: row.lastError ?? undefined,
    });
  }
);

/**
 * GET /api/workspaces/:id/connectors/status  (any authenticated member)
 *
 * Connection state for the 753-app catalog for this tenant's dedicated engine:
 *   → { engine, connectedApps: string[] (short names), connectedCount, baseUrl? }
 *
 * `baseUrl` is the tenant's AP instance URL (for building a connect deep-link);
 * NO secret (token) is ever returned. Best-effort: an unreachable engine simply
 * yields an empty connectedApps list with the current engine status.
 */
workspaceIntegrationsRouter.get(
  "/:id/connectors/status",
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    await getWorkspace(tenantId, workspaceId);

    const { engine, connectedApps, baseUrl } = await listTenantConnections(tenantId, workspaceId);
    res.json({
      engine,
      connectedApps,
      connectedCount: connectedApps.length,
      ...(baseUrl ? { baseUrl } : {}),
    });
  }
);

/**
 * GET /api/workspaces/:id/connectors/connect-url  (any authenticated member)
 *
 * Returns a one-tab deep-link into the tenant's dedicated engine that lands the
 * user already logged in, so "Connect" doesn't dead-end on AP's /sign-in page.
 * We hand the stored owner session to AP's own /authenticate?response= page
 * (which persists it in the browser). The session is decrypted server-side and
 * only leaves as part of this URL to the tenant's own instance.
 */
workspaceIntegrationsRouter.get(
  "/:id/connectors/connect-url",
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    await getWorkspace(tenantId, workspaceId);

    const row = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
    if (!row) {
      throw new HttpError(404, "NOT_FOUND", "No Activepieces engine has been provisioned yet.");
    }
    const base = apBaseUrl(row.hostPort);

    const server = await prisma.mCPServer.findFirst({
      where: { tenantId, workspaceId, name: ACTIVEPIECES_SERVER_NAME },
    });
    // Optional piece to land directly on that app's connection page.
    const piece = typeof req.query.piece === "string" ? req.query.piece : "";
    const display = typeof req.query.display === "string" ? req.query.display : "";
    const connectionsPath = row.projectId
      ? `/projects/${row.projectId}/connections${
          piece
            ? `?pieceName=${encodeURIComponent(piece)}${
                display ? `&displayName=${encodeURIComponent(display)}` : ""
              }`
            : ""
        }`
      : "";

    const sessionEnc = (server?.config as Record<string, unknown> | null)?.apSessionEnc;
    if (typeof sessionEnc !== "string") {
      // No stored session (engine still booting or provisioned before this
      // feature) — open the engine root; AP will ask the user to sign in.
      return res.json({ url: base, connectionsUrl: base + connectionsPath, authenticated: false });
    }
    let session: string;
    try {
      session = decryptSecret(sessionEnc);
    } catch {
      return res.json({ url: base, connectionsUrl: base + connectionsPath, authenticated: false });
    }
    // AP's /authenticate persists the session then hard-redirects to /flows, so
    // it can't drop the user straight on the connections page. `connectionsUrl`
    // is the direct link that works once the session exists (persists ~1 week);
    // the UI opens /authenticate the first time to establish it.
    const url = `${base}/authenticate?response=${encodeURIComponent(session)}`;
    res.json({ url, connectionsUrl: base + connectionsPath, authenticated: true });
  }
);

/* ---------- One-click integrated OAuth (CLOUD_OAUTH2) ----------------------- */

/**
 * Loads a catalog connector by short name and asserts it is an OAUTH2 app. A
 * non-OAUTH2 app (SECRET_TEXT/CUSTOM_AUTH/…) can't be one-clicked and is a 400
 * pointing the user at the engine's connections page instead.
 */
function loadOAuth2Connector(piece: string) {
  const connector = getConnector(piece);
  if (!connector) {
    throw new HttpError(404, "NOT_FOUND", `Unknown connector "${piece}".`);
  }
  if (connector.authType !== "OAUTH2") {
    throw new HttpError(
      400,
      "UNSUPPORTED_AUTH",
      `"${connector.displayName}" does not use OAuth2 (${connector.authType}); connect it via the engine connections page instead.`
    );
  }
  return connector;
}

/**
 * GET /api/workspaces/:id/connectors/:piece/oauth-authorize-url  (member)
 *
 * Builds the provider consent URL for a predefined (cloud) OAuth app on the
 * tenant's engine. The frontend opens `authorizationUrl` in a popup and listens
 * for the `code` that secrets.activepieces.com posts back.
 *   → { authorizationUrl, redirectUrl }
 * 424 when the app has no predefined cloud OAuth app / the registry is down.
 * No secret (session JWT, verifier) is ever returned.
 */
workspaceIntegrationsRouter.get(
  "/:id/connectors/:piece/oauth-authorize-url",
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    const piece = String(req.params.piece);
    await getWorkspace(tenantId, workspaceId);

    const connector = loadOAuth2Connector(piece);
    const session = await getServiceSession(tenantId, workspaceId);

    const clientId = await fetchPredefinedClientId(connector.pieceName, connector.name);
    if (!clientId) {
      throw new HttpError(
        424,
        "AP_PREDEFINED_UNAVAILABLE",
        `Predefined OAuth app unavailable for ${connector.displayName}; connect it via the engine UI instead.`
      );
    }

    const { authorizationUrl, codeVerifier } = await buildAuthorizeUrl(session, connector, clientId);
    stashCodeVerifier(tenantId, workspaceId, piece, codeVerifier);

    res.json({ authorizationUrl, redirectUrl: CLOUD_REDIRECT_URL });
  }
);

const OAuthCompleteBody = z.object({ code: z.string().min(1) });

/**
 * POST /api/workspaces/:id/connectors/:piece/oauth-complete  (member)
 *   body { code }
 *
 * Exchanges the authorization `code` into a saved CLOUD_OAUTH2 connection in the
 * tenant's engine (token exchange happens engine-side). No secret is returned.
 *   → { connected: true, displayName }
 */
workspaceIntegrationsRouter.post(
  "/:id/connectors/:piece/oauth-complete",
  validateBody(OAuthCompleteBody),
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    const piece = String(req.params.piece);
    const { code } = req.body as z.infer<typeof OAuthCompleteBody>;
    await getWorkspace(tenantId, workspaceId);

    const connector = loadOAuth2Connector(piece);
    const session = await getServiceSession(tenantId, workspaceId);

    const clientId = await fetchPredefinedClientId(connector.pieceName, connector.name);
    if (!clientId) {
      throw new HttpError(
        424,
        "AP_PREDEFINED_UNAVAILABLE",
        `Predefined OAuth app unavailable for ${connector.displayName}; connect it via the engine UI instead.`
      );
    }

    const codeVerifier = takeCodeVerifier(tenantId, workspaceId, piece);
    const { displayName } = await createCloudConnection(session, connector, clientId, code, {
      codeVerifier,
    });

    res.json({ connected: true, displayName });
  }
);
