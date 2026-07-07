import { config } from "../../config";
import { HttpError } from "../../middleware/error";
import {
  AuthorizeContext,
  ExchangeContext,
  MCPOAuthProvider,
  OAuthError,
  TokenSet,
} from "./provider";

const AUTHORIZE_ENDPOINT = "https://slack.com/oauth/v2/authorize";
const TOKEN_ENDPOINT = "https://slack.com/api/oauth.v2.access";

/** Bot scopes required per tool. */
const TOOL_SCOPES: Record<string, string[]> = {
  list_channels: ["channels:read"],
  read_channel: ["channels:read", "channels:history"],
  post_message: ["chat:write"],
};

interface SlackTokenResponse {
  ok: boolean;
  error?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

function credentials(): { clientId: string; clientSecret: string } {
  if (!config.SLACK_CLIENT_ID || !config.SLACK_CLIENT_SECRET) {
    throw new HttpError(
      502,
      "PROVIDER_UNAVAILABLE",
      "Slack OAuth is not configured — set SLACK_CLIENT_ID and SLACK_CLIENT_SECRET."
    );
  }
  return { clientId: config.SLACK_CLIENT_ID, clientSecret: config.SLACK_CLIENT_SECRET };
}

async function tokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  if (!res.ok) throw new OAuthError("slack", `token endpoint returned ${res.status}`);
  const data = (await res.json()) as SlackTokenResponse;
  if (!data.ok || !data.access_token) {
    throw new OAuthError("slack", data.error ?? "no access token");
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
    scopes: data.scope ? data.scope.split(",").filter(Boolean) : [],
  };
}

/**
 * Slack OAuth v2 (bot token). Slack does not support PKCE for confidential
 * clients — state remains the CSRF protection; the code_verifier is unused.
 */
export class SlackOAuthProvider implements MCPOAuthProvider {
  readonly name = "slack";

  defaultScopes(allowedTools: string[]): string[] {
    const scopes = new Set<string>();
    for (const tool of allowedTools) {
      for (const scope of TOOL_SCOPES[tool] ?? []) scopes.add(scope);
    }
    if (scopes.size === 0) scopes.add("channels:read");
    return [...scopes];
  }

  authorizeUrl(ctx: AuthorizeContext): string {
    const { clientId } = credentials();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: ctx.redirectUri,
      state: ctx.state,
      scope: ctx.scopes.join(","),
    });
    return `${AUTHORIZE_ENDPOINT}?${params.toString()}`;
  }

  async exchangeCode(ctx: ExchangeContext): Promise<TokenSet> {
    const { clientId, clientSecret } = credentials();
    return tokenRequest({
      client_id: clientId,
      client_secret: clientSecret,
      code: ctx.code,
      redirect_uri: ctx.redirectUri,
    });
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    const { clientId, clientSecret } = credentials();
    return tokenRequest({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
  }

  async revoke(accessToken: string): Promise<void> {
    await fetch("https://slack.com/api/auth.revoke", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/x-www-form-urlencoded",
      },
    }).catch(() => undefined);
  }
}
