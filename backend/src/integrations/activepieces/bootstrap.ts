import { randomBytes } from "crypto";
import { ApInstanceStatus } from "@prisma/client";
import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { encryptSecret, decryptSecret } from "../../mcp/crypto";
import { ensureActivepiecesServer, ACTIVEPIECES_SERVER_NAME } from "./service";
import { ensureTenantInstance, apBaseUrl } from "./instance";
import {
  ApEmailTakenError,
  createPlatform,
  mintMcpToken,
  resolveProjectId,
  signIn,
  signUp,
} from "./apClient";

/**
 * End-to-end provisioning of a tenant's dedicated Activepieces instance:
 *
 *   container (ensureTenantInstance) → service account (sign-up / sign-in) →
 *   project id → MCP token → register the workspace's "activepieces" MCP server
 *   (ensureActivepiecesServer, which also runs tool discovery).
 *
 * Best-effort but fully reported: any failure is caught, recorded on the row
 * (status ERROR + lastError), and returned as a recap — it never throws.
 */

export interface ProvisionRecap {
  status: "RUNNING" | "ERROR";
  baseUrl: string;
  projectId?: string;
  toolsCount?: number;
  lastError?: string;
}

const SERVICE_EMAIL = (tenantId: string) => `svc-${tenantId}@arken.local`;

/** Generates or reuses the service credentials, persisting an encrypted secret. */
async function ensureServiceCredentials(
  tenantId: string,
  existingEmail: string | null,
  existingPasswordEnc: string | null
): Promise<{ email: string; password: string }> {
  if (existingEmail && existingPasswordEnc) {
    return { email: existingEmail, password: decryptSecret(existingPasswordEnc) };
  }
  const email = existingEmail ?? SERVICE_EMAIL(tenantId);
  const password = randomBytes(24).toString("base64url"); // ~32 chars, strong
  await prisma.tenantActivepieces.update({
    where: { tenantId },
    data: { serviceEmail: email, servicePasswordEnc: encryptSecret(password) },
  });
  return { email, password };
}

export async function provisionTenantActivepieces(
  tenantId: string,
  workspaceId: string
): Promise<ProvisionRecap> {
  let baseUrl = "";
  try {
    const instance = await ensureTenantInstance(tenantId);
    baseUrl = instance.baseUrl;
    const row = instance.row;

    const { email, password } = await ensureServiceCredentials(
      tenantId,
      row.serviceEmail,
      row.servicePasswordEnc
    );

    // First sign-up on a fresh instance creates the auto-verified owner; if the
    // account already exists, fall back to sign-in.
    let auth;
    try {
      auth = await signUp({
        baseUrl,
        email,
        password,
        firstName: "Arken",
        lastName: "Service",
      });
    } catch (err) {
      if (err instanceof ApEmailTakenError) {
        auth = await signIn({ baseUrl, email, password });
      } else {
        throw err;
      }
    }

    // A fresh Community owner gets an ONBOARDING token with no project. Creating
    // the platform+project is the one-shot that upgrades it to a USER token
    // scoped to a real project (required to mint the MCP token). Idempotent
    // enough for our flow: a re-provision that lands back here just creates a
    // fresh platform on the tenant's own dedicated instance.
    if (!auth.projectId) {
      auth = await createPlatform({ baseUrl, jwt: auth.token, name: "Arken" });
    }

    const projectId = await resolveProjectId(baseUrl, auth.token, auth.projectId);
    const mcp = await mintMcpToken({ baseUrl, jwt: auth.token, projectId });

    await prisma.tenantActivepieces.update({
      where: { tenantId },
      data: {
        projectId,
        mcpTokenEnc: encryptSecret(mcp.token),
        status: ApInstanceStatus.RUNNING,
        lastError: null,
      },
    });

    const { tools } = await ensureActivepiecesServer(tenantId, workspaceId, {
      baseUrl,
      token: mcp.token,
      projectId,
      discover: true,
    });

    // Persist the owner session (USER JWT + project) on the MCP server's config
    // JSON so the UI can hand it to AP's /authenticate?response= page and open
    // the tenant's engine already logged in (instead of AP's sign-in wall).
    const server = await prisma.mCPServer.findFirst({
      where: { tenantId, workspaceId, name: ACTIVEPIECES_SERVER_NAME },
    });
    if (server) {
      await prisma.mCPServer.update({
        where: { id: server.id },
        data: {
          config: {
            ...((server.config as Record<string, unknown>) ?? {}),
            apSessionEnc: encryptSecret(JSON.stringify({ token: auth.token, projectId })),
          },
        },
      });
    }

    logger.info(
      { tenantId, workspaceId, projectId, toolsCount: tools.length },
      "activepieces provisioned for tenant"
    );

    return { status: "RUNNING", baseUrl, projectId, toolsCount: tools.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ tenantId, workspaceId, err: message }, "activepieces provisioning failed");
    await prisma.tenantActivepieces
      .update({
        where: { tenantId },
        data: { status: ApInstanceStatus.ERROR, lastError: message.slice(0, 1000) },
      })
      .catch(() => undefined);
    return { status: "ERROR", baseUrl, lastError: message };
  }
}

/**
 * Re-authenticates the service account and rotates the MCP token, then refreshes
 * the workspace's registered "activepieces" server with the new token. Exported
 * for the MCP_UNAUTHORIZED recovery path; intentionally NOT wired into proxy.ts.
 */
export async function refreshToken(
  tenantId: string,
  workspaceId: string
): Promise<{ token: string; projectId: string }> {
  const row = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
  if (!row || !row.serviceEmail || !row.servicePasswordEnc) {
    throw new Error(`No provisioned Activepieces service account for tenant ${tenantId}.`);
  }
  const baseUrl = apBaseUrl(row.hostPort);
  const password = decryptSecret(row.servicePasswordEnc);
  const auth = await signIn({ baseUrl, email: row.serviceEmail, password });
  const projectId = await resolveProjectId(baseUrl, auth.token, row.projectId ?? auth.projectId);
  const mcp = await mintMcpToken({ baseUrl, jwt: auth.token, projectId });

  await prisma.tenantActivepieces.update({
    where: { tenantId },
    data: { projectId, mcpTokenEnc: encryptSecret(mcp.token) },
  });
  await ensureActivepiecesServer(tenantId, workspaceId, {
    baseUrl,
    token: mcp.token,
    projectId,
    discover: false,
  });
  return { token: mcp.token, projectId };
}
