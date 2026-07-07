import { config } from "../../config";

/**
 * Isolated, env-driven configuration for the Activepieces integration. Nothing
 * here is required for the platform to boot — an absent BASE_URL simply means
 * the "Add Activepieces" one-click path has no defaults to prefill.
 */
export interface ActivepiecesConfig {
  baseUrl: string | null;
  mcpToken: string | null;
  projectId: string | null;
  toolFilter: string | null;
}

export function activepiecesConfig(): ActivepiecesConfig {
  return {
    baseUrl: config.ACTIVEPIECES_BASE_URL ?? null,
    mcpToken: config.ACTIVEPIECES_MCP_TOKEN ?? null,
    projectId: config.ACTIVEPIECES_PROJECT_ID ?? null,
    toolFilter: config.ACTIVEPIECES_TOOL_FILTER ?? null,
  };
}

/** Normalizes a base URL into the Streamable-HTTP MCP endpoint (<base>/mcp). */
export function activepiecesMcpEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/mcp") ? trimmed : `${trimmed}/mcp`;
}
