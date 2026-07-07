/**
 * OAuth 2.1 provider abstraction for remote MCP connections (§5.2).
 * Authorization-code flow with PKCE — the only accepted mechanism.
 */

export interface AuthorizeContext {
  redirectUri: string;
  state: string;
  codeChallenge: string; // S256
  scopes: string[];
}

export interface ExchangeContext {
  redirectUri: string;
  code: string;
  codeVerifier: string;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string[];
}

export interface MCPOAuthProvider {
  readonly name: string;
  /** Minimal default scopes; widened only when allowedTools requires it. */
  defaultScopes(allowedTools: string[]): string[];
  authorizeUrl(ctx: AuthorizeContext): string;
  exchangeCode(ctx: ExchangeContext): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  revoke(accessToken: string): Promise<void>;
}

export class OAuthError extends Error {
  constructor(
    public provider: string,
    message: string
  ) {
    super(message);
    this.name = "OAuthError";
  }
}
