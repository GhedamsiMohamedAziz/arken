import { config } from "../config";
import { prisma } from "../prisma";

/**
 * Enterprise SSO (WorkOS). This layer is fully functional for CONFIG — an org
 * admin sets which email domain uses SSO and the WorkOS connection id, and the
 * login page detects SSO domains. The live IdP handshake (authorize redirect +
 * callback code-exchange) activates only once WORKOS_API_KEY + WORKOS_CLIENT_ID
 * are set (`config.ssoProviderConfigured`); until then authorize returns a clear
 * "not configured" so nothing silently half-works.
 */

export interface PublicSso {
  enabled: boolean;
  domain: string | null;
  connectionId: string | null;
  provider: string;
  /** Whether the WorkOS credentials are present server-side. */
  providerConfigured: boolean;
}

export async function getSso(tenantId: string): Promise<PublicSso> {
  const row = await prisma.ssoConnection.findUnique({ where: { tenantId } });
  return {
    enabled: row?.enabled ?? false,
    domain: row?.domain ?? null,
    connectionId: row?.connectionId ?? null,
    provider: row?.provider ?? "workos",
    providerConfigured: config.ssoProviderConfigured,
  };
}

export async function upsertSso(
  tenantId: string,
  input: { domain: string; connectionId?: string | null; enabled: boolean }
): Promise<PublicSso> {
  const domain = input.domain.trim().toLowerCase();
  const connectionId = input.connectionId?.trim() || null;
  await prisma.ssoConnection.upsert({
    where: { tenantId },
    create: { tenantId, domain, connectionId, enabled: input.enabled },
    update: { domain, connectionId, enabled: input.enabled },
  });
  return getSso(tenantId);
}

function domainOf(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const d = email.slice(at + 1).trim().toLowerCase();
  return d || null;
}

/** Login-page probe: is SSO enabled for this email's domain? */
export async function lookupSsoByEmail(
  email: string
): Promise<{ sso: boolean; domain: string | null }> {
  const domain = domainOf(email);
  if (!domain) return { sso: false, domain: null };
  const row = await prisma.ssoConnection.findFirst({ where: { domain, enabled: true } });
  return { sso: Boolean(row), domain };
}

export interface SsoAuthorization {
  ok: boolean;
  url?: string;
  reason?: string;
}

/** Builds the WorkOS authorization URL for a domain, or explains why it can't. */
export async function buildSsoAuthorization(domain: string): Promise<SsoAuthorization> {
  const d = domain.trim().toLowerCase();
  const row = await prisma.ssoConnection.findFirst({ where: { domain: d, enabled: true } });
  if (!row) return { ok: false, reason: "SSO is not enabled for this domain." };
  if (!config.ssoProviderConfigured) {
    return {
      ok: false,
      reason: "SSO provider is not configured yet (set WORKOS_API_KEY and WORKOS_CLIENT_ID).",
    };
  }
  const params = new URLSearchParams({
    client_id: config.WORKOS_CLIENT_ID!,
    redirect_uri: config.WORKOS_REDIRECT_URI,
    response_type: "code",
    ...(row.connectionId ? { connection: row.connectionId } : { domain: d }),
  });
  return { ok: true, url: `https://api.workos.com/sso/authorize?${params.toString()}` };
}
