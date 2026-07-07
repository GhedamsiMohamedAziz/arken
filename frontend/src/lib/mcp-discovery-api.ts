import { request } from './api'
import type { MCPServer } from './platform-api'

/**
 * MCP dynamic-discovery + Activepieces integration API. Kept OUT of
 * platform-api.ts (owned by another workstream) so the two evolve independently.
 */

export interface DiscoveredTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** Extra fields the backend adds to an MCP-transport HTTP server. */
export interface McpServerExtras {
  mcp?: boolean
  discoveredTools?: DiscoveredTool[]
}

export type McpServerWithDiscovery = MCPServer & McpServerExtras

export const mcpDiscoveryApi = {
  /** Runs tools/list against an MCP HTTP server and stores the discovered tools. */
  discover(serverId: string): Promise<{ server: McpServerWithDiscovery; tools: DiscoveredTool[] }> {
    return request(`/api/mcp-servers/${serverId}/discover`, { method: 'POST' })
  },

  /** Upserts the workspace's "activepieces" MCP server and discovers its tools. */
  addActivepieces(
    workspaceId: string,
    input: { baseUrl?: string; token: string; projectId?: string; toolFilter?: string },
  ): Promise<{ server: McpServerWithDiscovery; tools: DiscoveredTool[] }> {
    return request(`/api/workspaces/${workspaceId}/integrations/activepieces`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
}
