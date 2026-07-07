import { config } from "../../config";
import { HttpError } from "../../middleware/error";
import { SlackOAuthProvider } from "./slack";
import { GoogleOAuthProvider } from "./google";
import {
  AuthorizeContext,
  ExchangeContext,
  MCPOAuthProvider,
  OAuthError,
  TokenSet,
} from "./provider";

const AUTHORIZE_ENDPOINT = "https://github.com/login/oauth/authorize";
const TOKEN_ENDPOINT = "https://github.com/login/oauth/access_token";

/** Tools that require write access to repositories. */
const WRITE_TOOLS = new Set(["create_repo", "create_pr", "create_issue", "push_commit", "merge_pr"]);

/**
 * Tools that touch the user's repositories. GitHub's classic OAuth has NO
 * read-only-private scope: `public_repo` sees only PUBLIC repos, so a user
 * whose repos are private gets an empty list_repos. Any of these tools — read
 * or write — therefore needs the umbrella `repo` scope to work on private repos.
 */
const REPO_TOOLS = new Set([
  "list_repos",
  "get_repo",
  "get_file",
  "list_issues",
  "search_code",
  ...WRITE_TOOLS,
]);

interface GitHubTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

function credentials(): { clientId: string; clientSecret: string } {
  if (!config.GITHUB_OAUTH_CLIENT_ID || !config.GITHUB_OAUTH_CLIENT_SECRET) {
    throw new HttpError(
      502,
      "PROVIDER_UNAVAILABLE",
      "GitHub OAuth is not configured — set GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET."
    );
  }
  return {
    clientId: config.GITHUB_OAUTH_CLIENT_ID,
    clientSecret: config.GITHUB_OAUTH_CLIENT_SECRET,
  };
}

async function tokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new OAuthError("github", `token endpoint returned ${res.status}`);
  }
  const data = (await res.json()) as GitHubTokenResponse;
  if (data.error || !data.access_token) {
    throw new OAuthError("github", data.error_description ?? data.error ?? "no access token");
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
    scopes: data.scope ? data.scope.split(",").filter(Boolean) : [],
  };
}

export class GitHubOAuthProvider implements MCPOAuthProvider {
  readonly name = "github";

  defaultScopes(allowedTools: string[]): string[] {
    // `repo` is required for ANY private-repo access (read or write): classic
    // OAuth has no read-only-private scope, and public_repo alone makes
    // list_repos return [] for users whose repositories are private.
    const needsRepo = allowedTools.some((t) => REPO_TOOLS.has(t));
    return needsRepo ? ["repo"] : ["read:user"];
  }

  authorizeUrl(ctx: AuthorizeContext): string {
    const { clientId } = credentials();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: ctx.redirectUri,
      state: ctx.state,
      scope: ctx.scopes.join(" "),
      response_type: "code",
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
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
  }

  async revoke(accessToken: string): Promise<void> {
    const { clientId, clientSecret } = credentials();
    // Best-effort: delete the OAuth app grant for this token.
    await fetch(`https://api.github.com/applications/${clientId}/grant`, {
      method: "DELETE",
      headers: {
        authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        accept: "application/vnd.github+json",
      },
      body: JSON.stringify({ access_token: accessToken }),
    }).catch(() => undefined);
  }
}

export function providerFor(type: string): MCPOAuthProvider {
  if (type === "GITHUB") return new GitHubOAuthProvider();
  if (type === "SLACK") return new SlackOAuthProvider();
  if (type === "GOOGLE") return new GoogleOAuthProvider();
  throw new HttpError(422, "VALIDATION_ERROR", `No OAuth provider for MCP type ${type}.`);
}
