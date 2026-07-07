import { config } from "../../config";
import { HttpError } from "../../middleware/error";
import {
  AuthorizeContext,
  ExchangeContext,
  MCPOAuthProvider,
  OAuthError,
  TokenSet,
} from "./provider";

const AUTHORIZE_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

const TOOL_SCOPES: Record<string, string[]> = {
  list_events: ["https://www.googleapis.com/auth/calendar.readonly"],
  create_event: ["https://www.googleapis.com/auth/calendar.events"],
};

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

function credentials(): { clientId: string; clientSecret: string } {
  if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) {
    throw new HttpError(
      502,
      "PROVIDER_UNAVAILABLE",
      "Google OAuth is not configured — set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET."
    );
  }
  return { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET };
}

async function tokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!res.ok || data.error || !data.access_token) {
    throw new OAuthError("google", data.error_description ?? data.error ?? `HTTP ${res.status}`);
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
    scopes: data.scope ? data.scope.split(" ").filter(Boolean) : [],
  };
}

/** Google OAuth 2.0 with PKCE + offline access (refresh tokens). */
export class GoogleOAuthProvider implements MCPOAuthProvider {
  readonly name = "google";

  defaultScopes(allowedTools: string[]): string[] {
    const scopes = new Set<string>();
    for (const tool of allowedTools) {
      for (const scope of TOOL_SCOPES[tool] ?? []) scopes.add(scope);
    }
    if (scopes.size === 0) scopes.add("https://www.googleapis.com/auth/calendar.readonly");
    return [...scopes];
  }

  authorizeUrl(ctx: AuthorizeContext): string {
    const { clientId } = credentials();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: ctx.redirectUri,
      response_type: "code",
      state: ctx.state,
      scope: ctx.scopes.join(" "),
      access_type: "offline",
      prompt: "consent",
      code_challenge: ctx.codeChallenge,
      code_challenge_method: "S256",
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
      grant_type: "authorization_code",
      code_verifier: ctx.codeVerifier,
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
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(accessToken)}`, {
      method: "POST",
    }).catch(() => undefined);
  }
}
