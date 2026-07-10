import { ApiError, request } from './api'

export type WorkspaceStatus = 'CREATING' | 'RUNNING' | 'STOPPED' | 'ERROR' | 'DELETED'
export type RunStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMEOUT' | 'CANCELLED'
export type AgentType = 'DEVELOPER' | 'QA' | 'MARKETING' | 'CUSTOM'

export interface Workspace {
  id: string
  name: string
  status: WorkspaceStatus
  statusReason: string | null
  containerRunning: boolean | null
  lastActiveAt: string
  createdAt: string
  /** Present on list responses only; older API responses may omit them. */
  agentCount?: number
  activeRuns?: number
}

export interface Agent {
  id: string
  workspaceId: string
  workspaceName?: string
  type: AgentType
  name: string
  model: string
  systemPrompt: string
  defaultSystemPrompt: string
  createdAt: string
}

export interface Run {
  id: string
  workspaceId: string
  agentId: string
  agentName?: string
  workspaceName?: string
  trigger?: { id: string; source: string; triggerType: string } | null
  status: RunStatus
  input: string
  output: string | null
  errorMessage: string | null
  exitCode: number | null
  inputTokens: number
  outputTokens: number
  costUsd: number
  rerunOfRunId: string | null
  rerunOfAgentName: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export interface CostBreakdownRow {
  key: string
  label: string
  inputTokens: number
  outputTokens: number
  costUsd: number
  calls: number
}

export interface CostSummary {
  from: string | null
  to: string | null
  totals: { inputTokens: number; outputTokens: number; costUsd: number; calls: number }
  breakdown: CostBreakdownRow[]
  groupBy: 'workspace' | 'agent' | 'model'
}

export const platformApi = {
  listWorkspaces(): Promise<{ workspaces: Workspace[] }> {
    return request('/api/workspaces')
  },
  createWorkspace(name: string): Promise<{ workspace: Workspace }> {
    return request('/api/workspaces', { method: 'POST', body: JSON.stringify({ name }) })
  },
  getWorkspace(id: string): Promise<{ workspace: Workspace }> {
    return request(`/api/workspaces/${id}`)
  },
  startWorkspace(id: string): Promise<{ workspace: Workspace }> {
    return request(`/api/workspaces/${id}/start`, { method: 'POST' })
  },
  stopWorkspace(id: string): Promise<{ workspace: Workspace }> {
    return request(`/api/workspaces/${id}/stop`, { method: 'POST' })
  },
  deleteWorkspace(id: string, purge = false): Promise<{ message: string }> {
    return request(`/api/workspaces/${id}${purge ? '?purge=true' : ''}`, { method: 'DELETE' })
  },

  listAgents(workspaceId: string): Promise<{ agents: Agent[] }> {
    return request(`/api/workspaces/${workspaceId}/agents`)
  },
  /** Every agent across the tenant's workspaces (each carries workspaceName). */
  listAllAgents(): Promise<{ agents: Agent[] }> {
    return request(`/api/agents`)
  },
  /** Enabled models an agent may be configured with (curated catalog). */
  listModels(): Promise<{ models: string[] }> {
    return request(`/api/models`)
  },
  createAgent(
    workspaceId: string,
    input: { name: string; model: string; systemPrompt: string },
  ): Promise<{ agent: Agent }> {
    return request(`/api/workspaces/${workspaceId}/agents`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  updateAgent(
    agentId: string,
    input: { name?: string; model?: string; systemPrompt?: string },
  ): Promise<{ agent: Agent }> {
    return request(`/api/agents/${agentId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    })
  },
  deleteAgent(agentId: string): Promise<{ message: string }> {
    return request(`/api/agents/${agentId}`, { method: 'DELETE' })
  },

  createRun(
    workspaceId: string,
    input: { agentId: string; input: string; timeoutMs?: number; rerunOfRunId?: string },
  ): Promise<{ runId: string; status: RunStatus }> {
    return request(`/api/workspaces/${workspaceId}/runs`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  listRuns(params: {
    workspaceId?: string
    status?: RunStatus
    cursor?: string
    limit?: number
  }): Promise<{ runs: Run[]; nextCursor: string | null }> {
    const qs = new URLSearchParams()
    if (params.workspaceId) qs.set('workspaceId', params.workspaceId)
    if (params.status) qs.set('status', params.status)
    if (params.cursor) qs.set('cursor', params.cursor)
    if (params.limit) qs.set('limit', String(params.limit))
    return request(`/api/runs?${qs.toString()}`)
  },
  getRun(id: string): Promise<{ run: Run }> {
    return request(`/api/runs/${id}`)
  },
  cancelRun(id: string): Promise<{ run: Run }> {
    return request(`/api/runs/${id}/cancel`, { method: 'POST' })
  },

  costSummary(params: {
    from?: string
    to?: string
    groupBy: 'workspace' | 'agent' | 'model'
  }): Promise<CostSummary> {
    const qs = new URLSearchParams({ groupBy: params.groupBy })
    if (params.from) qs.set('from', params.from)
    if (params.to) qs.set('to', params.to)
    return request(`/api/costs/summary?${qs.toString()}`)
  },

  search(q: string): Promise<{ results: SearchResult[] }> {
    return request(`/api/search?q=${encodeURIComponent(q)}`)
  },
  getOrg(): Promise<{ org: Org }> {
    return request('/api/org')
  },
  updateOrg(input: { name: string }): Promise<{ org: Org }> {
    return request('/api/org', { method: 'PATCH', body: JSON.stringify(input) })
  },
  listAudit(params?: {
    cursor?: string
    limit?: number
  }): Promise<{ entries: AuditEntry[]; nextCursor: string | null }> {
    const qs = new URLSearchParams()
    if (params?.cursor) qs.set('cursor', params.cursor)
    if (params?.limit) qs.set('limit', String(params.limit))
    const s = qs.toString()
    return request(`/api/org/audit${s ? `?${s}` : ''}`)
  },
  getSso(): Promise<{ sso: Sso }> {
    return request('/api/org/sso')
  },
  updateSso(input: {
    domain: string
    connectionId?: string
    enabled: boolean
  }): Promise<{ sso: Sso }> {
    return request('/api/org/sso', { method: 'PUT', body: JSON.stringify(input) })
  },
}

export interface Sso {
  enabled: boolean
  domain: string | null
  connectionId: string | null
  provider: string
  /** Whether the WorkOS credentials are present server-side. */
  providerConfigured: boolean
}

export interface SearchResult {
  type: 'workspace' | 'agent' | 'workflow' | 'flow'
  id: string
  label: string
  href: string
}

export interface Org {
  id: string
  name: string
  slug: string
  plan: string
  seats: number
  memberCount: number
  workspaceCount: number
  createdAt: string
}

export interface AuditEntry {
  id: string
  actorEmail: string
  action: string
  targetType: string | null
  targetLabel: string | null
  metadata: unknown
  createdAt: string
}

/* ---------- Phase 2: events, workflows, MCP, trace ---------- */

export type RunEventType =
  | 'RUN_STARTED'
  | 'RUN_PROGRESS'
  | 'LLM_CALL'
  | 'TOOL_CALL'
  | 'FILE_WRITE'
  | 'AGENT_SWITCH'
  | 'RUN_COMPLETED'
  | 'RUN_FAILED'

export interface RunEvent {
  seq: number
  type: RunEventType
  payload: Record<string, unknown>
  createdAt: string
}

export type ExecutionStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'

export type StepConditionOperator =
  | 'contains'
  | 'not_contains'
  | 'equals'
  | 'not_equals'
  | 'is_empty'
  | 'is_not_empty'

export interface StepCondition {
  source: 'previous' | 'input'
  operator: StepConditionOperator
  value?: string
}

export interface WorkflowStep {
  order: number
  agentType: AgentType | 'PLANNER' | 'REVIEWER'
  inputTemplate: string
  /** Pauses the execution on this step until an admin approves it. */
  requiresApproval?: boolean
  /** C4: only run this step when the predicate holds; else skip it. */
  condition?: StepCondition | null
}

export interface Workflow {
  id: string
  workspaceId: string
  name: string
  description: string | null
  createdAt: string
  steps: WorkflowStep[]
}

export interface StepRunSummary {
  runId: string
  stepOrder: number
  agentName: string
  agentType: string
  status: RunStatus
  output: string | null
  errorMessage: string | null
  inputTokens: number
  outputTokens: number
  costUsd: number
  startedAt: string | null
  finishedAt: string | null
}

export interface WorkflowExecution {
  id: string
  workflowId: string
  workflowName?: string
  workspaceId: string
  status: ExecutionStatus
  currentStepOrder: number | null
  input: string
  output: string | null
  errorMessage: string | null
  failedStepOrder: number | null
  totalInputTokens: number
  totalOutputTokens: number
  totalCostUsd: number
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
  steps?: StepRunSummary[]
}

export type MCPServerType = 'FILESYSTEM' | 'GITHUB' | 'SLACK' | 'GOOGLE' | 'HTTP' | 'BROWSER'
export type MCPConnectionStatus =
  | 'LOCAL'
  | 'DISCONNECTED'
  | 'PENDING_AUTH'
  | 'CONNECTED'
  | 'ERROR'
  | 'REVOKED'

export interface MCPServer {
  id: string
  workspaceId: string
  name: string
  type: MCPServerType
  enabled: boolean
  config: Record<string, unknown>
  allowedTools: string[]
  connection: {
    status: MCPConnectionStatus
    scopes: string[]
    expiresAt: string | null
    lastError: string | null
  }
  createdAt: string
}

export interface TraceNode {
  run: {
    id: string
    kind: string
    status: RunStatus
    agentId: string
    agentName: string
    agentType: string
    stepOrder: number | null
    depth: number
    startedAt: string | null
    finishedAt: string | null
    createdAt: string
  }
  events: RunEvent[]
  children: TraceNode[]
  costs: {
    self: { inputTokens: number; outputTokens: number; costUsd: number }
    aggregated: { inputTokens: number; outputTokens: number; costUsd: number }
  }
  tools: Array<{
    server: string
    tool: string
    calls: number
    failures: number
    totalDurationMs: number
  }>
}

/** Scrubbed, auth-free replay for a public share link. */
export interface PublicReplay {
  run: {
    agentName: string
    agentType: string
    kind: string
    status: RunStatus
    depth: number
    stepOrder: number | null
    createdAt: string
    startedAt: string | null
    finishedAt: string | null
  }
  events: RunEvent[]
  children: PublicReplay[]
  costs: TraceNode['costs']
}

export const phase2Api = {
  listRunEvents(
    runId: string,
    params: { afterSeq?: number; limit?: number } = {},
  ): Promise<{ events: RunEvent[]; nextAfterSeq: number | null }> {
    const qs = new URLSearchParams()
    if (params.afterSeq !== undefined) qs.set('afterSeq', String(params.afterSeq))
    if (params.limit) qs.set('limit', String(params.limit))
    return request(`/api/runs/${runId}/events?${qs.toString()}`)
  },
  getRunTrace(runId: string): Promise<TraceNode> {
    return request(`/api/runs/${runId}/trace`)
  },

  /* ---------- Public replay share links (D2) ---------- */
  getRunShareToken(runId: string): Promise<{ shared: boolean; token?: string | null }> {
    return request(`/api/runs/${runId}/share`)
  },
  mintRunShare(runId: string): Promise<{ token: string }> {
    return request(`/api/runs/${runId}/share`, { method: 'POST' })
  },
  revokeRunShare(runId: string): Promise<{ message: string }> {
    return request(`/api/runs/${runId}/share`, { method: 'DELETE' })
  },
  /** Auth-free — resolves a public share token to its scrubbed replay. */
  getPublicReplay(token: string): Promise<{ replay: PublicReplay }> {
    return request(`/api/public/replay/${token}`)
  },

  createWorkflow(
    workspaceId: string,
    input: { name: string; description?: string; steps: WorkflowStep[] },
  ): Promise<{ workflow: Workflow }> {
    return request(`/api/workspaces/${workspaceId}/workflows`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  listWorkflows(workspaceId: string): Promise<{ workflows: Workflow[] }> {
    return request(`/api/workspaces/${workspaceId}/workflows`)
  },
  updateWorkflow(
    id: string,
    input: { name?: string; description?: string; steps?: WorkflowStep[] },
  ): Promise<{ workflow: Workflow }> {
    return request(`/api/workflows/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    })
  },
  deleteWorkflow(id: string): Promise<{ message: string }> {
    return request(`/api/workflows/${id}`, { method: 'DELETE' })
  },
  createExecution(
    workflowId: string,
    input: string,
  ): Promise<{ executionId: string; status: ExecutionStatus }> {
    return request(`/api/workflows/${workflowId}/executions`, {
      method: 'POST',
      body: JSON.stringify({ input }),
    })
  },
  listExecutions(params: {
    workspaceId?: string
    cursor?: string
    limit?: number
  }): Promise<{ executions: WorkflowExecution[]; nextCursor: string | null }> {
    const qs = new URLSearchParams()
    if (params.workspaceId) qs.set('workspaceId', params.workspaceId)
    if (params.cursor) qs.set('cursor', params.cursor)
    if (params.limit) qs.set('limit', String(params.limit))
    return request(`/api/workflow-executions?${qs.toString()}`)
  },
  getExecution(id: string): Promise<{ execution: WorkflowExecution }> {
    return request(`/api/workflow-executions/${id}`)
  },
  retryExecution(id: string): Promise<{ execution: WorkflowExecution }> {
    return request(`/api/workflow-executions/${id}/retry`, { method: 'POST' })
  },
  cancelExecution(id: string): Promise<{ execution: WorkflowExecution }> {
    return request(`/api/workflow-executions/${id}/cancel`, { method: 'POST' })
  },

  createMcpServer(
    workspaceId: string,
    input: {
      name: string
      type: MCPServerType
      config: Record<string, unknown>
      allowedTools: string[]
    },
  ): Promise<{ server: MCPServer }> {
    return request(`/api/workspaces/${workspaceId}/mcp-servers`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  listMcpServers(workspaceId: string): Promise<{ servers: MCPServer[] }> {
    return request(`/api/workspaces/${workspaceId}/mcp-servers`)
  },
  connectMcpServer(id: string): Promise<{ authorizeUrl: string }> {
    return request(`/api/mcp-servers/${id}/connect`, { method: 'POST' })
  },
  setMcpEnabled(id: string, enabled: boolean): Promise<{ server: MCPServer }> {
    return request(`/api/mcp-servers/${id}/${enabled ? 'enable' : 'disable'}`, {
      method: 'POST',
    })
  },
  renameMcpServer(id: string, name: string): Promise<{ server: MCPServer }> {
    return request(`/api/mcp-servers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    })
  },
  deleteMcpServer(id: string): Promise<{ message: string }> {
    return request(`/api/mcp-servers/${id}`, { method: 'DELETE' })
  },
}

/* ---------- Activepieces engine: per-tenant dedicated instance ---------- */

export type ApProvisionStatus = 'NONE' | 'PENDING' | 'RUNNING' | 'ERROR' | 'STOPPED'

export interface ApProvisionState {
  status: ApProvisionStatus
  toolsCount: number
  baseUrl?: string
  lastError?: string
}

export const activepiecesProvisionApi = {
  /** Kicks off (or re-triggers) the background boot pipeline. Returns 202. */
  provision(workspaceId: string): Promise<{ status: ApProvisionStatus }> {
    return request(
      `/api/workspaces/${workspaceId}/integrations/activepieces/provision`,
      { method: 'POST' },
    )
  },
  status(workspaceId: string): Promise<ApProvisionState> {
    return request(
      `/api/workspaces/${workspaceId}/integrations/activepieces/status`,
    )
  },
}

/* ---------- App Connectors: native catalog (720+ apps) ---------- */

export type ConnectorAuthType =
  | 'OAUTH2'
  | 'SECRET_TEXT'
  | 'CUSTOM_AUTH'
  | 'BASIC_AUTH'
  | 'NONE'

export interface ConnectorOAuth {
  authUrl: string
  tokenUrl: string
  scopes: string[]
}

export interface Connector {
  name: string
  pieceName: string
  displayName: string
  logoUrl: string
  description: string
  categories: string[]
  authType: ConnectorAuthType
  authOptions: string[]
  oauth: ConnectorOAuth | null
  actionCount: number
  triggerCount: number
  version: string
}

export interface ConnectorList {
  items: Connector[]
  total: number
  categories: string[]
}

/** Per-tenant connection state for the app catalog, backed by the dedicated engine. */
export type ConnectorsEngineStatus = 'NONE' | 'PENDING' | 'RUNNING' | 'ERROR'

export interface ConnectorsStatus {
  /** Lifecycle of this workspace's dedicated Activepieces engine. */
  engine: ConnectorsEngineStatus
  /** Short connector names (e.g. `slack`, `gmail`) currently connected. */
  connectedApps: string[]
  connectedCount: number
  /** Base URL of the tenant's engine — present once provisioned; deep-link root. */
  baseUrl?: string
}

export const connectorsApi = {
  list(
    params: {
      q?: string
      category?: string
      authType?: ConnectorAuthType
      limit?: number
      offset?: number
    } = {},
  ): Promise<ConnectorList> {
    const qs = new URLSearchParams()
    if (params.q) qs.set('q', params.q)
    if (params.category) qs.set('category', params.category)
    if (params.authType) qs.set('authType', params.authType)
    if (params.limit !== undefined) qs.set('limit', String(params.limit))
    if (params.offset !== undefined) qs.set('offset', String(params.offset))
    const query = qs.toString()
    return request(`/api/connectors${query ? `?${query}` : ''}`)
  },
  get(name: string): Promise<{ connector: Connector }> {
    return request(`/api/connectors/${encodeURIComponent(name)}`)
  },
  /** Connection state (per connector) for a workspace's dedicated engine. */
  status(workspaceId: string): Promise<ConnectorsStatus> {
    return request(`/api/workspaces/${workspaceId}/connectors/status`)
  },
  /**
   * Deep-links into the tenant engine. `url` establishes the session (AP's
   * /authenticate, lands on /flows); `connectionsUrl` drops straight on the
   * app's connection page (works once the session exists).
   */
  connectUrl(
    workspaceId: string,
    piece?: string,
    display?: string,
  ): Promise<{ url: string; connectionsUrl: string; authenticated: boolean }> {
    const qs = new URLSearchParams()
    if (piece) qs.set('piece', piece)
    if (display) qs.set('display', display)
    const query = qs.toString()
    return request(
      `/api/workspaces/${workspaceId}/connectors/connect-url${query ? `?${query}` : ''}`,
    )
  },
  /**
   * One-click OAuth (OAUTH2 connectors only). Returns the provider authorization
   * URL to open in a popup, plus the redirect origin the popup posts `code` back
   * from (`https://secrets.activepieces.com/redirect`). The PKCE code verifier
   * stays server-side; the browser only relays the `code`.
   */
  oauthAuthorizeUrl(
    workspaceId: string,
    piece: string,
  ): Promise<{ authorizationUrl: string; redirectUrl: string }> {
    return request(
      `/api/workspaces/${workspaceId}/connectors/${encodeURIComponent(piece)}/oauth-authorize-url`,
    )
  },
  /**
   * Completes the OAuth flow: exchanges the `code` relayed by the popup for a
   * stored connection on the tenant engine. No secret ever reaches the browser.
   */
  oauthComplete(
    workspaceId: string,
    piece: string,
    code: string,
  ): Promise<{ connected: boolean; displayName: string }> {
    return request(
      `/api/workspaces/${workspaceId}/connectors/${encodeURIComponent(piece)}/oauth-complete`,
      { method: 'POST', body: JSON.stringify({ code }) },
    )
  },
}

/* ---------- Automations: hooks, schedules, trigger activity ---------- */

export type TriggerType =
  | 'WEBHOOK'
  | 'CRON'
  | 'GMAIL'
  | 'SLACK'
  | 'GITHUB'
  | 'CALENDAR'
  | 'NOTION'
  | 'INTERNAL'

export type TriggerRunStatus = 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED' | 'CANCELLED'

export interface TriggerHook {
  id: string
  workspaceId: string
  agentId: string | null
  workflowId: string | null
  name: string
  source: TriggerType
  token: string
  inputTemplate: string
  enabled: boolean
  /** Whether a signing secret is set (the secret itself is never returned). */
  hasSecret: boolean
  createdAt: string
}

export interface TriggerSchedule {
  id: string
  workspaceId: string
  agentId: string | null
  workflowId: string | null
  name: string
  cron: string
  /** IANA timezone the cron is evaluated in (defaults to "UTC"). */
  timezone: string
  input: string
  enabled: boolean
  lastFiredAt: string | null
  createdAt: string
}

export interface TenantTriggerRun {
  id: string
  triggerType: TriggerType
  source: string
  status: TriggerRunStatus
  retryCount: number
  hookId: string | null
  scheduleId: string | null
  errorMessage: string | null
  extRunId: string | null
  runIds: string[]
  executionIds: string[]
  costUsd: number
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export const automationsApi = {
  listHooks(workspaceId: string): Promise<{ hooks: TriggerHook[] }> {
    return request(`/api/workspaces/${workspaceId}/hooks`)
  },
  createHook(
    workspaceId: string,
    input: {
      name: string
      agentId?: string
      workflowId?: string
      source: TriggerType
      inputTemplate: string
      secret?: string
    },
  ): Promise<{ hook: TriggerHook }> {
    return request(`/api/workspaces/${workspaceId}/hooks`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  setHookEnabled(id: string, enabled: boolean): Promise<{ hook: TriggerHook }> {
    return request(`/api/trigger/hooks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    })
  },
  /** Widens the enabled-only PATCH: any subset of the editable fields. */
  updateHook(
    _workspaceId: string,
    id: string,
    fields: {
      name?: string
      source?: TriggerType
      agentId?: string
      workflowId?: string
      inputTemplate?: string
      enabled?: boolean
      /** string sets/rotates the signing secret; null clears it. */
      secret?: string | null
    },
  ): Promise<{ hook: TriggerHook }> {
    return request(`/api/trigger/hooks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(fields),
    })
  },
  deleteHook(id: string): Promise<{ message: string }> {
    return request(`/api/trigger/hooks/${id}`, { method: 'DELETE' })
  },

  listSchedules(workspaceId: string): Promise<{ schedules: TriggerSchedule[] }> {
    return request(`/api/workspaces/${workspaceId}/schedules`)
  },
  createSchedule(
    workspaceId: string,
    input: {
      name: string
      agentId?: string
      workflowId?: string
      cron: string
      timezone?: string
      input: string
    },
  ): Promise<{ schedule: TriggerSchedule }> {
    return request(`/api/workspaces/${workspaceId}/schedules`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  setScheduleEnabled(id: string, enabled: boolean): Promise<{ schedule: TriggerSchedule }> {
    return request(`/api/trigger/schedules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    })
  },
  /** Widens the enabled-only PATCH: any subset of the editable fields. */
  updateSchedule(
    _workspaceId: string,
    id: string,
    fields: {
      name?: string
      agentId?: string
      workflowId?: string
      cron?: string
      timezone?: string
      input?: string
      enabled?: boolean
    },
  ): Promise<{ schedule: TriggerSchedule }> {
    return request(`/api/trigger/schedules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(fields),
    })
  },
  deleteSchedule(id: string): Promise<{ message: string }> {
    return request(`/api/trigger/schedules/${id}`, { method: 'DELETE' })
  },

  listTriggerRuns(workspaceId: string, limit = 15): Promise<{ triggerRuns: TenantTriggerRun[] }> {
    return request(`/api/workspaces/${workspaceId}/trigger-runs?limit=${limit}`)
  },

  /** Fires the public ingress — the same call an external service would make. */
  testHook(token: string, payload: Record<string, unknown>): Promise<{ triggerRunId: string }> {
    return request(`/api/hooks/${token}`, { method: 'POST', body: JSON.stringify(payload) })
  },
}

export type EventStreamMessage =
  | { kind: 'event'; event: RunEvent }
  | { kind: 'end' }

/**
 * SSE stream of structured run events with gapless reconnect: tracks the last
 * seq and resends it as `Last-Event-ID` with exponential backoff.
 */
export function streamRunEvents(
  runId: string,
  onMessage: (msg: EventStreamMessage) => void,
): () => void {
  const controller = new AbortController()
  let lastSeq = 0
  let backoff = 1000
  let stopped = false

  const connect = async (): Promise<void> => {
    const token = localStorage.getItem('token')
    try {
      const res = await fetch(`/api/runs/${runId}/events/stream`, {
        // Session rides the httpOnly cookie; Bearer stays as a legacy fallback.
        credentials: 'include',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(lastSeq > 0 ? { 'Last-Event-ID': String(lastSeq) } : {}),
        },
        signal: controller.signal,
      })
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`)
      backoff = 1000

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      let eventName = ''

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trimEnd()
          buf = buf.slice(nl + 1)
          if (line.startsWith('event: ')) {
            eventName = line.slice(7)
          } else if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6))
              if (eventName === 'run-event') {
                lastSeq = Math.max(lastSeq, data.seq)
                onMessage({ kind: 'event', event: data })
              } else if (eventName === 'end') {
                onMessage({ kind: 'end' })
                stopped = true
              }
            } catch {
              // Ignore malformed frames.
            }
          }
        }
      }
    } catch {
      // fallthrough to reconnect
    }
    if (!stopped && !controller.signal.aborted) {
      setTimeout(() => void connect(), backoff)
      backoff = Math.min(backoff * 2, 15_000)
    }
  }

  void connect()
  return () => {
    stopped = true
    controller.abort()
  }
}

/* ---------- Approvals: human-in-the-loop ---------- */

export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED'

export interface Approval {
  id: string
  workspaceId: string
  kind: 'WORKFLOW_STEP'
  status: ApprovalStatus
  title: string
  context: {
    workflowId?: string
    workflowName?: string
    stepOrder?: number
    agentType?: string
    inputPreview?: string
    [key: string]: unknown
  }
  decidedById: string | null
  decidedByName: string | null
  decidedAt: string | null
  decisionReason: string | null
  expiresAt: string
  executionId: string | null
  stepOrder: number | null
  createdAt: string
}

export const approvalsApi = {
  list(
    params: { status?: ApprovalStatus; limit?: number; cursor?: string } = {},
  ): Promise<{ approvals: Approval[]; nextCursor?: string | null }> {
    const qs = new URLSearchParams()
    if (params.status) qs.set('status', params.status)
    if (params.limit) qs.set('limit', String(params.limit))
    if (params.cursor) qs.set('cursor', params.cursor)
    return request(`/api/approvals?${qs.toString()}`)
  },
  /** Lightweight badge count — safe to poll. */
  countPending(): Promise<{ pending: number }> {
    return request('/api/approvals/count')
  },
  approve(id: string): Promise<{ approval: Approval }> {
    return request(`/api/approvals/${id}/approve`, { method: 'POST' })
  },
  reject(id: string, reason?: string): Promise<{ approval: Approval }> {
    return request(`/api/approvals/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason?.trim() || undefined }),
    })
  },
}

/* ---------- Team: members + invitations ---------- */

export type TeamRole = 'OWNER' | 'ADMIN' | 'MEMBER'

export interface TeamMember {
  id: string
  name: string
  email: string
  role: TeamRole
  avatarUrl: string
  createdAt: string
}

export interface TeamInvitation {
  id: string
  email: string
  role: TeamRole
  invitedByName: string | null
  expiresAt: string
  createdAt: string
}

export interface InvitationPreview {
  teamName: string
  inviterName: string | null
  email: string
}

export const teamApi = {
  list(): Promise<{ members: TeamMember[]; invitations: TeamInvitation[] }> {
    return request('/api/team')
  },
  invite(input: { email: string; role: TeamRole }): Promise<{ invitation: TeamInvitation }> {
    return request('/api/team/invitations', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  revoke(invitationId: string): Promise<{ message: string }> {
    return request(`/api/team/invitations/${invitationId}`, { method: 'DELETE' })
  },
  /** Re-sends a pending invitation with a fresh token and refreshed expiry. */
  resendInvitation(invitationId: string): Promise<{ invitation: TeamInvitation }> {
    return request(`/api/team/invitations/${invitationId}/resend`, { method: 'POST' })
  },
  updateRole(memberId: string, role: TeamRole): Promise<{ member: TeamMember }> {
    return request(`/api/team/members/${memberId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    })
  },
  removeMember(memberId: string): Promise<{ message: string }> {
    return request(`/api/team/members/${memberId}`, { method: 'DELETE' })
  },
  /**
   * Public — inspects an invite token to frame the signup screen. Called from
   * the UNAUTHENTICATED signup page, so it must not send the auth header: a
   * plain fetch to the rewritten /api path (never the auth'd request helper).
   * Throws on any non-2xx (invalid/expired/accepted → 404).
   */
  async inspectInvitation(token: string): Promise<InvitationPreview> {
    const res = await fetch(
      `/api/team/invitations/inspect?token=${encodeURIComponent(token)}`,
    )
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      const message =
        body?.error?.message ?? 'This invitation is invalid or has expired.'
      throw new ApiError(message, res.status)
    }
    return res.json() as Promise<InvitationPreview>
  },
  /** Public — redeems an invite token into a new account + session. */
  accept(input: {
    token: string
    name: string
    password: string
  }): Promise<{ token: string; user: { id: string; name: string; email: string } }> {
    return request('/api/team/invitations/accept', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
}

/* ---------- Platform admin: model catalog (pricing) ---------- */

export type ModelProvider = 'anthropic' | 'openai'

export interface AdminModelPricing {
  id: string
  model: string
  provider: ModelProvider
  inputPerMTokUsd: number
  outputPerMTokUsd: number
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export const adminModelsApi = {
  list(): Promise<{ models: AdminModelPricing[] }> {
    return request('/api/admin/models')
  },
  create(input: {
    model: string
    provider: ModelProvider
    inputPerMTokUsd: number
    outputPerMTokUsd: number
    enabled?: boolean
  }): Promise<{ model: AdminModelPricing }> {
    return request('/api/admin/models', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  update(
    id: string,
    input: {
      provider?: ModelProvider
      inputPerMTokUsd?: number
      outputPerMTokUsd?: number
      enabled?: boolean
    },
  ): Promise<{ model: AdminModelPricing }> {
    return request(`/api/admin/models/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    })
  },
}

export type StreamEvent =
  | { type: 'log'; line: string }
  | { type: 'status'; status: RunStatus }

/**
 * Subscribes to a run's SSE log stream (fetch-based so the JWT can be sent).
 * Returns an abort function.
 */
export function streamRunLogs(
  runId: string,
  onEvent: (event: StreamEvent) => void,
): () => void {
  const controller = new AbortController()
  const token = localStorage.getItem('token')

  void (async () => {
    try {
      const res = await fetch(`/api/runs/${runId}/stream`, {
        // Session rides the httpOnly cookie; Bearer stays as a legacy fallback.
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        signal: controller.signal,
      })
      if (!res.ok || !res.body) return

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      let eventName = ''

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })

        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trimEnd()
          buf = buf.slice(nl + 1)
          if (line.startsWith('event: ')) {
            eventName = line.slice(7)
          } else if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6))
              if (eventName === 'log') onEvent({ type: 'log', line: data.line })
              if (eventName === 'status') onEvent({ type: 'status', status: data.status })
            } catch {
              // Ignore malformed frames.
            }
          }
        }
      }
    } catch {
      // Aborted or network error — polling covers status updates.
    }
  })()

  return () => controller.abort()
}

/* ---------- Workflows Marketplace ---------- */

export interface FlowStepDef {
  id: string
  name?: string
  piece: string
  action?: string
  inputs?: Record<string, unknown>
  /** branch sub-steps (piece: "branch") */
  branches?: { whenTrue?: FlowStepDef[]; whenFalse?: FlowStepDef[] }
  /** loop body (piece: "loop") */
  loop?: FlowStepDef[]
}

export interface FlowDefinition {
  trigger: { type: string; piece?: string; settings?: Record<string, unknown> }
  steps: FlowStepDef[]
}

export interface MarketplaceTemplate {
  id: string
  externalId: string | null
  name: string
  description: string | null
  category: string | null
  tags: string[]
  icon: string | null
  definition: FlowDefinition
  createdAt: string
}

export interface InstalledFlow {
  id: string
  name: string
  description: string | null
  workspaceId: string
  templateId: string | null
  createdAt: string
}

export interface InstallResult {
  flow: InstalledFlow
  trigger: { kind: 'hook' | 'schedule'; id: string; name: string; token?: string }
}

export type FlowRunStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'

export interface FlowStepResult {
  id: string
  piece: string
  status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED'
  output?: unknown
  error?: string
  /** Nested results for branch/loop steps. */
  children?: FlowStepResult[]
}

export interface FlowDetail extends InstalledFlow {
  definition: FlowDefinition
}

export interface FlowRun {
  id: string
  flowId: string
  status: FlowRunStatus
  trigger: unknown
  output: unknown
  steps: FlowStepResult[] | null
  error: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export const marketplaceApi = {
  listTemplates(params?: { category?: string; q?: string }): Promise<{ templates: MarketplaceTemplate[] }> {
    const qs = new URLSearchParams()
    if (params?.category) qs.set('category', params.category)
    if (params?.q) qs.set('q', params.q)
    const suffix = qs.toString()
    return request(`/api/marketplace/templates${suffix ? `?${suffix}` : ''}`)
  },
  listCategories(): Promise<{ categories: string[] }> {
    return request('/api/marketplace/categories')
  },
  getTemplate(id: string): Promise<{ template: MarketplaceTemplate }> {
    return request(`/api/marketplace/templates/${id}`)
  },
  install(templateId: string, input: { workspaceId: string; name?: string }): Promise<InstallResult> {
    return request(`/api/marketplace/templates/${templateId}/install`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  listFlows(workspaceId?: string): Promise<{ flows: InstalledFlow[] }> {
    return request(`/api/marketplace/flows${workspaceId ? `?workspaceId=${workspaceId}` : ''}`)
  },
  getFlow(id: string): Promise<{ flow: FlowDetail }> {
    return request(`/api/marketplace/flows/${id}`)
  },
  listFlowRuns(id: string): Promise<{ runs: FlowRun[] }> {
    return request(`/api/marketplace/flows/${id}/runs`)
  },
  runFlow(id: string, trigger?: unknown): Promise<{ run: FlowRun }> {
    return request(`/api/marketplace/flows/${id}/run`, {
      method: 'POST',
      body: JSON.stringify({ trigger: trigger ?? {} }),
    })
  },
  deleteFlow(id: string): Promise<{ message: string }> {
    return request(`/api/marketplace/flows/${id}`, { method: 'DELETE' })
  },
  updateFlow(
    id: string,
    patch: { name?: string; description?: string | null; definition?: FlowDefinition },
  ): Promise<{ flow: FlowDetail }> {
    return request(`/api/marketplace/flows/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
  },
  createFlow(input: {
    workspaceId: string
    name: string
    description?: string | null
    definition: FlowDefinition
  }): Promise<{ flow: InstalledFlow }> {
    return request('/api/marketplace/flows', { method: 'POST', body: JSON.stringify(input) })
  },
}

/* ---------- GATHER: semantic enrich & classify (D1) ---------- */

export type GatherClass =
  | 'incident'
  | 'deployment'
  | 'security'
  | 'customer'
  | 'commerce'
  | 'data'
  | 'automation'
  | 'routine'

export interface GatherClassification {
  id: string
  category: GatherClass
  priority: number
  confidence: number
}

export const gatherApi = {
  classify(
    events: Array<{ id: string; text: string; source?: string; kind?: string }>,
  ): Promise<{ classifications: GatherClassification[] }> {
    return request('/api/gather/classify', { method: 'POST', body: JSON.stringify({ events }) })
  },
}
