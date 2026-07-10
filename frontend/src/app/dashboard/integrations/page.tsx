'use client'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  ArrowRightIcon,
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  DotsThreeIcon,
  FolderIcon,
  GithubLogoIcon,
  GlobeIcon,
  GoogleLogoIcon,
  LightningIcon,
  SlackLogoIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlugsConnectedIcon,
  PlugIcon,
  PlusIcon,
  TrashIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { EmptyCta } from '@/components/empty-cta'
import { Reveal } from '@/components/reveal'
import {
  activepiecesProvisionApi,
  connectorsApi,
  phase2Api,
  platformApi,
  type ApProvisionState,
  type Connector,
  type ConnectorAuthType,
  type ConnectorsStatus,
  type MCPServer,
  type MCPServerType,
  type Workspace,
} from '@/lib/platform-api'
import { mcpDiscoveryApi, type McpServerWithDiscovery } from '@/lib/mcp-discovery-api'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { cn } from '@/lib/utils'

const TYPE_META: Record<MCPServerType, { icon: typeof GlobeIcon; hint: string }> = {
  FILESYSTEM: { icon: FolderIcon, hint: 'Local — read/write files, sandboxed to your workspace files' },
  GITHUB: { icon: GithubLogoIcon, hint: 'Remote — OAuth required, runs securely on Arken' },
  SLACK: { icon: SlackLogoIcon, hint: 'Remote — OAuth required, runs securely on Arken' },
  GOOGLE: { icon: GoogleLogoIcon, hint: 'Google Calendar — OAuth required, runs securely on Arken' },
  HTTP: { icon: GlobeIcon, hint: 'Remote — JSON requests against a base URL' },
  BROWSER: { icon: GlobeIcon, hint: 'Remote — fetches web pages as text' },
}

// OAuth providers get a fixed, recognizable name (one per workspace) so agents
// and the UI always show the real provider instead of an arbitrary label.
const CANONICAL_NAME: Partial<Record<MCPServerType, string>> = {
  GITHUB: 'github',
  SLACK: 'slack',
  GOOGLE: 'google-calendar',
}

const DEFAULT_TOOLS: Record<MCPServerType, string> = {
  FILESYSTEM: 'read_file, write_file, list_dir',
  GITHUB: 'list_repos, get_repo, create_repo, list_issues, create_issue, get_file, search_code',
  SLACK: 'list_channels, read_channel, post_message',
  GOOGLE: 'list_events, create_event',
  HTTP: 'request',
  BROWSER: 'fetch_page',
}

// Provider picker tiles for the Add dialog (order = display order).
const PROVIDERS: { type: MCPServerType; label: string; kind: string }[] = [
  { type: 'GITHUB', label: 'GitHub', kind: 'OAuth' },
  { type: 'SLACK', label: 'Slack', kind: 'OAuth' },
  { type: 'GOOGLE', label: 'Google Calendar', kind: 'OAuth' },
  { type: 'FILESYSTEM', label: 'Filesystem', kind: 'Local' },
  { type: 'HTTP', label: 'HTTP API', kind: 'Custom URL' },
  { type: 'BROWSER', label: 'Browser', kind: 'Remote' },
]

const STATUS_STYLE: Record<string, string> = {
  LOCAL: 'bg-sky-500/10 text-sky-700 dark:text-sky-400',
  CONNECTED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  PENDING_AUTH: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  DISCONNECTED: 'bg-muted text-muted-foreground',
  ERROR: 'bg-red-500/10 text-red-700 dark:text-red-400',
  REVOKED: 'bg-muted text-muted-foreground',
}

// Colored tile behind each provider's logo in the card header.
const PROVIDER_TILE: Record<MCPServerType, string> = {
  FILESYSTEM: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  GITHUB: 'bg-foreground/5 text-foreground',
  SLACK: 'bg-[#4A154B]/10 text-[#4A154B] dark:text-[#e0b3e2]',
  GOOGLE: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  HTTP: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  BROWSER: 'bg-teal-500/10 text-teal-600 dark:text-teal-400',
}

// Compact "in 3d" / "12h ago" style relative time for token expiry.
function formatRelative(iso: string): string {
  const diffMs = new Date(iso).getTime() - Date.now()
  const abs = Math.abs(diffMs)
  const mins = Math.round(abs / 60000)
  const hours = Math.round(abs / 3_600_000)
  const days = Math.round(abs / 86_400_000)
  const value = days >= 1 ? `${days}d` : hours >= 1 ? `${hours}h` : `${mins}m`
  return diffMs >= 0 ? `in ${value}` : `${value} ago`
}

// Display-only label for a tool id: "ap_build_flow" → "Build flow".
// Ids stay raw everywhere else (keys, lookups, API calls).
function humanizeToolName(id: string): string {
  const label = id.replace(/^ap_/, '').replaceAll('_', ' ')
  return label.charAt(0).toUpperCase() + label.slice(1)
}

// Display-level "connected": OAuth providers need a live OAuth connection;
// local/HTTP engine servers (no OAuth flow) count as connected once enabled,
// so the summary agrees with the engine card's "Running" state above it.
function isDisplayConnected(server: MCPServer): boolean {
  return (
    server.connection.status === 'CONNECTED' ||
    (server.enabled && CANONICAL_NAME[server.type] === undefined)
  )
}

function McpPageInner() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const [tab, setTab] = useState('servers')
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)
  const [servers, setServers] = useState<MCPServer[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [addOpen, setAddOpen] = useState(false)
  const [name, setName] = useState('')
  const [type, setType] = useState<MCPServerType>('GITHUB')
  const [baseUrl, setBaseUrl] = useState('')
  const [tools, setTools] = useState(DEFAULT_TOOLS.GITHUB)
  const [creating, setCreating] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const [pending, setPending] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<MCPServer | null>(null)

  // Rename dialog
  const [renameTarget, setRenameTarget] = useState<MCPServer | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)

  // MCP tool discovery
  const [discovering, setDiscovering] = useState<string | null>(null)

  // Add-Activepieces dialog
  const [apOpen, setApOpen] = useState(false)
  const [apBaseUrl, setApBaseUrl] = useState('')
  const [apToken, setApToken] = useState('')
  const [apProjectId, setApProjectId] = useState('')
  const [apFilter, setApFilter] = useState('')
  const [apCreating, setApCreating] = useState(false)
  const [apError, setApError] = useState<string | null>(null)

  async function handleRename(e: FormEvent) {
    e.preventDefault()
    if (!renameTarget) return
    setRenameError(null)
    setPending(renameTarget.id)
    try {
      await phase2Api.renameMcpServer(renameTarget.id, renameValue.trim())
      setRenameTarget(null)
      await load()
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Unable to rename server.')
    } finally {
      setPending(null)
    }
  }

  // OAuth redirect feedback (?connected= / ?error=) — consume once, then clear
  // the params so a refresh doesn't resurrect the notice.
  useEffect(() => {
    const connected = searchParams.get('connected')
    const err = searchParams.get('error')
    if (connected) {
      // One-shot consumption of the OAuth redirect param — must run as an
      // effect since it also strips the param from the URL below.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotice(`“${connected}” connected via OAuth.`)
    }
    if (err) setError(err)
    if (connected || err) {
      // Strip only the one-shot feedback params — keep e.g. ?workspace intact.
      const params = new URLSearchParams(searchParams.toString())
      params.delete('connected')
      params.delete('error')
      const qs = params.toString()
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'Unable to load workspaces.'),
      )
  }, [])

  const load = useCallback(async () => {
    if (!workspaceId) return
    try {
      const { servers } = await phase2Api.listMcpServers(workspaceId)
      setServers(servers)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load tool servers.')
    }
  }, [workspaceId])

  // Reset the skeleton at render time when the workspace changes (load is
  // reused elsewhere — refresh, mutations, polling — so it stays as-is above;
  // this effect duplicates the initial fetch for the workspace-change case).
  const workspaceKey = workspaceId ?? ''
  const [loadedWorkspaceKey, setLoadedWorkspaceKey] = useState(workspaceKey)
  if (loadedWorkspaceKey !== workspaceKey) {
    setLoadedWorkspaceKey(workspaceKey)
    setServers(null)
  }

  useEffect(() => {
    if (!workspaceId) return
    let active = true
    phase2Api
      .listMcpServers(workspaceId)
      .then(({ servers }) => {
        if (!active) return
        setServers(servers)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load tool servers.')
      })
    return () => {
      active = false
    }
  }, [workspaceId])

  // Poll while an OAuth connect is pending (the user is on the provider tab).
  useEffect(() => {
    const hasPending = servers?.some((s) => s.connection.status === 'PENDING_AUTH')
    if (!hasPending) return
    const timer = setInterval(load, 3_000)
    return () => clearInterval(timer)
  }, [servers, load])

  async function handleAdd(e: FormEvent) {
    e.preventDefault()
    setAddError(null)
    setCreating(true)
    try {
      await phase2Api.createMcpServer(workspaceId, {
        name: CANONICAL_NAME[type] ?? name.trim(),
        type,
        config: type === 'HTTP' ? { baseUrl: baseUrl.trim() } : {},
        allowedTools: tools
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      })
      setAddOpen(false)
      setName('')
      await load()
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Unable to add server.')
    } finally {
      setCreating(false)
    }
  }

  async function handleConnect(server: MCPServer) {
    setPending(server.id)
    setError(null)
    try {
      const { authorizeUrl } = await phase2Api.connectMcpServer(server.id)
      window.open(authorizeUrl, '_blank', 'noopener')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start OAuth flow.')
    } finally {
      setPending(null)
    }
  }

  async function handleToggle(server: MCPServer, enabled: boolean) {
    setPending(server.id)
    try {
      await phase2Api.setMcpEnabled(server.id, enabled)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update server.')
    } finally {
      setPending(null)
    }
  }

  async function handleDiscover(server: MCPServer) {
    setDiscovering(server.id)
    setError(null)
    setNotice(null)
    try {
      const { tools } = await mcpDiscoveryApi.discover(server.id)
      setNotice(`Discovered ${tools.length} tool${tools.length === 1 ? '' : 's'} on “${server.name}”.`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tool discovery failed.')
    } finally {
      setDiscovering(null)
    }
  }

  async function handleAddActivepieces(e: FormEvent) {
    e.preventDefault()
    setApError(null)
    setApCreating(true)
    try {
      const { tools } = await mcpDiscoveryApi.addActivepieces(workspaceId, {
        baseUrl: apBaseUrl.trim() || undefined,
        token: apToken.trim(),
        projectId: apProjectId.trim() || undefined,
        toolFilter: apFilter.trim() || undefined,
      })
      setApOpen(false)
      setApToken('')
      setApProjectId('')
      setNotice(`Automation engine connected — discovered ${tools.length} tool${tools.length === 1 ? '' : 's'}.`)
      await load()
    } catch (err) {
      setApError(err instanceof Error ? err.message : 'Unable to connect Activepieces.')
    } finally {
      setApCreating(false)
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    setPending(deleteTarget.id)
    try {
      await phase2Api.deleteMcpServer(deleteTarget.id)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete server.')
    } finally {
      setPending(null)
    }
  }

  /* ---- Add-dialog derived state ---- */
  const isOAuth = CANONICAL_NAME[type] !== undefined
  const effectiveName = CANONICAL_NAME[type] ?? name
  const availableTools = DEFAULT_TOOLS[type].split(',').map((t) => t.trim()).filter(Boolean)
  const selectedTools = new Set(tools.split(',').map((t) => t.trim()).filter(Boolean))
  const canSubmit =
    effectiveName.trim().length >= 2 &&
    selectedTools.size > 0 &&
    (type !== 'HTTP' || baseUrl.trim().length > 4)

  function toggleTool(tool: string) {
    const set = new Set(tools.split(',').map((t) => t.trim()).filter(Boolean))
    if (set.has(tool)) set.delete(tool)
    else set.add(tool)
    setTools(Array.from(set).join(', '))
  }

  function pickProvider(t: MCPServerType) {
    setType(t)
    setTools(DEFAULT_TOOLS[t])
    setAddError(null)
  }

  return (
    <Reveal className="space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Integrations</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Connect the tools your agents can call — tool servers and native app connectors
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="w-full gap-6">
        <TabsList data-reveal>
          <TabsTrigger value="servers">Tool Servers</TabsTrigger>
          <TabsTrigger value="connectors">App Connectors (720+)</TabsTrigger>
        </TabsList>

        <TabsContent value="servers" className="space-y-6">
      <div data-reveal>
        <ActivepiecesEngineCard
          key={workspaceId}
          workspaceId={workspaceId}
          onViewConnectors={() => setTab('connectors')}
        />
      </div>

      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Tool servers</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            Tools your agents can call — remote connections are OAuth-only
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={workspaceId} onValueChange={setWorkspaceId}>
            <SelectTrigger className="w-48">
              <SelectValue placeholder="Workspace" />
            </SelectTrigger>
            <SelectContent>
              {(workspaces ?? []).map((ws) => (
                <SelectItem key={ws.id} value={ws.id}>
                  {ws.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={() => setAddOpen(true)} disabled={!workspaceId}>
            <PlusIcon />
            Add server
          </Button>
          {/* Niche bring-your-own option, demoted to an overflow menu so the
              primary action stands alone. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" aria-label="More connection options">
                <DotsThreeIcon weight="bold" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!workspaceId}
                onSelect={() => setApOpen(true)}
              >
                <PlugIcon />
                Add Activepieces (bring your own)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {notice && (
        <Alert data-reveal variant="success">
          <PlugsConnectedIcon weight="fill" />
          <AlertDescription className="flex items-center justify-between gap-3">
            {notice}
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={() => setNotice(null)}
              className="hover:opacity-70 focus-visible:ring-ring shrink-0 rounded px-1 text-base leading-none transition-opacity focus-visible:ring-2 focus-visible:outline-none"
            >
              ×
            </button>
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {servers !== null && servers.length > 0 && (
        <div data-reveal className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className="text-muted-foreground">
            <span className="text-foreground font-semibold">{servers.length}</span>{' '}
            {servers.length === 1 ? 'server' : 'servers'}
          </span>
          <span className="text-muted-foreground flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            <span className="text-foreground font-semibold">
              {servers.filter(isDisplayConnected).length}
            </span>{' '}
            connected
          </span>
          <span className="text-muted-foreground flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-amber-500" />
            <span className="text-foreground font-semibold">
              {servers.filter((s) => s.connection.status === 'PENDING_AUTH').length}
            </span>{' '}
            pending auth
          </span>
          <span className="text-muted-foreground flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-sky-500" />
            <span className="text-foreground font-semibold">
              {servers.filter((s) => s.enabled).length}
            </span>{' '}
            enabled
          </span>
        </div>
      )}

      {servers === null ? (
        <div data-reveal className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-52 w-full rounded-2xl" />
          ))}
        </div>
      ) : servers.length === 0 ? (
        <Card data-reveal>
          <CardContent className="flex min-h-64 flex-col items-center justify-center gap-1 text-center">
            <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
              <PlugsConnectedIcon className="size-6" />
            </div>
            <h2 className="mt-4 text-lg font-semibold">No tool servers</h2>
            <p className="text-muted-foreground max-w-sm text-sm">
              Add a GitHub, Slack or Google server and connect it with OAuth so your
              agents can use its tools.
            </p>
            <Button className="mt-4" onClick={() => setAddOpen(true)}>
              <PlusIcon />
              Add server
            </Button>
          </CardContent>
        </Card>
      ) : (
        <TooltipProvider>
        <div data-reveal className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {servers.map((server) => {
            const meta = TYPE_META[server.type]
            const status = server.connection.status
            const isRemote = ['GITHUB', 'SLACK', 'GOOGLE'].includes(server.type)
            const connected = status === 'CONNECTED'
            const busy = pending === server.id
            return (
              <div
                key={server.id}
                className={cn(
                  'bg-card ring-foreground/10 flex flex-col rounded-2xl p-5 ring-1 transition-shadow hover:shadow-md',
                  !server.enabled && 'opacity-60',
                )}
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className={cn(
                        'flex size-10 shrink-0 items-center justify-center rounded-xl',
                        PROVIDER_TILE[server.type],
                      )}
                    >
                      <meta.icon className="size-5" weight="fill" />
                    </div>
                    <div className="min-w-0">
                      <div
                        className={cn(
                          'truncate text-sm font-semibold',
                          server.name !== 'activepieces' && 'font-mono',
                        )}
                      >
                        {server.name === 'activepieces' ? 'Automation engine' : server.name}
                      </div>
                      <div className="text-muted-foreground text-xs capitalize">
                        {server.type.toLowerCase()}
                      </div>
                    </div>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="More"
                        disabled={pending !== null}
                      >
                        <DotsThreeIcon weight="bold" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {isRemote && connected && (
                        <DropdownMenuItem onSelect={() => handleConnect(server)}>
                          <ArrowsClockwiseIcon />
                          Reconnect (refresh access)
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        onSelect={() => {
                          setRenameTarget(server)
                          setRenameValue(server.name)
                          setRenameError(null)
                        }}
                      >
                        <PencilSimpleIcon />
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => setDeleteTarget(server)}
                      >
                        <TrashIcon />
                        {connected ? 'Disconnect & delete' : 'Delete'}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {/* Status */}
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Badge className={cn('border-0 font-medium', STATUS_STYLE[status])}>
                    <span
                      className={cn(
                        'size-1.5 rounded-full bg-current',
                        status === 'PENDING_AUTH' && 'animate-pulse',
                      )}
                    />
                    {status.replaceAll('_', ' ').toLowerCase()}
                  </Badge>
                  {connected && server.connection.expiresAt && (
                    <span className="text-muted-foreground text-xs">
                      token expires {formatRelative(server.connection.expiresAt)}
                    </span>
                  )}
                  {connected && server.connection.scopes.length > 0 && (
                    <span className="text-muted-foreground text-xs">
                      · {server.connection.scopes.length} scope
                      {server.connection.scopes.length > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
                {server.connection.lastError && (
                  <p className="text-destructive mt-2 line-clamp-2 text-xs">
                    {server.connection.lastError}
                  </p>
                )}

                {/* Tools — discovered MCP tools get a description tooltip */}
                {(() => {
                  const ext = server as McpServerWithDiscovery
                  const discovered = ext.discoveredTools ?? []
                  const descOf = (name: string) =>
                    discovered.find((d) => d.name === name)?.description ?? ''
                  return (
                    <div className="mt-3 flex flex-1 flex-wrap content-start gap-1">
                      {server.allowedTools.length === 0 ? (
                        <span className="text-muted-foreground text-xs">
                          {ext.mcp ? 'No tools discovered yet' : 'No tools enabled'}
                        </span>
                      ) : (
                        <>
                          {server.allowedTools.slice(0, 6).map((tool) => {
                            const desc = descOf(tool)
                            // Described chips are focusable buttons so keyboard and
                            // assistive-tech users can reach the tooltip content.
                            return desc ? (
                              <Tooltip key={tool}>
                                <TooltipTrigger asChild>
                                  <button
                                    type="button"
                                    className="bg-muted focus-visible:ring-ring cursor-default rounded-full px-2 py-0.5 font-mono text-[11px] focus-visible:ring-2 focus-visible:outline-none"
                                    aria-label={`${humanizeToolName(tool)}: ${desc}`}
                                  >
                                    {humanizeToolName(tool)}
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent>{desc}</TooltipContent>
                              </Tooltip>
                            ) : (
                              <span
                                key={tool}
                                className="bg-muted rounded-full px-2 py-0.5 font-mono text-[11px]"
                              >
                                {humanizeToolName(tool)}
                              </span>
                            )
                          })}
                          {server.allowedTools.length > 6 && (
                            <span className="text-muted-foreground px-1 text-[11px]">
                              +{server.allowedTools.length - 6}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  )
                })()}

                {/* Footer */}
                <div className="mt-4 flex items-center justify-between border-t pt-3">
                  <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
                    <Switch
                      checked={server.enabled}
                      disabled={pending !== null}
                      onCheckedChange={(v: boolean) => handleToggle(server, v)}
                    />
                    {server.enabled ? 'Enabled' : 'Disabled'}
                  </label>
                  {isRemote && !connected ? (
                    <Button size="sm" disabled={pending !== null} onClick={() => handleConnect(server)}>
                      {busy ? <CircleNotchIcon className="animate-spin" /> : <LinkIcon />}
                      Connect
                    </Button>
                  ) : connected ? (
                    <span className="flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      <CheckCircleIcon weight="fill" className="size-4" />
                      Ready for agents
                    </span>
                  ) : server.type === 'HTTP' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending !== null || discovering === server.id}
                      onClick={() => handleDiscover(server)}
                    >
                      {discovering === server.id ? (
                        <CircleNotchIcon className="animate-spin" />
                      ) : (
                        <MagnifyingGlassIcon />
                      )}
                      Discover tools
                    </Button>
                  ) : (
                    <span className="text-muted-foreground flex items-center gap-1 text-xs">
                      <FolderIcon className="size-3.5" />
                      Runs in your workspace
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        </TooltipProvider>
      )}
        </TabsContent>

        <TabsContent value="connectors">
          <AppConnectorsSection workspaceId={workspaceId} />
        </TabsContent>
      </Tabs>

      {/* Add Activepieces dialog */}
      <Dialog open={apOpen} onOpenChange={setApOpen}>
        <DialogContent>
          <form onSubmit={handleAddActivepieces}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2.5">
                <span className="bg-violet-500/10 text-violet-600 dark:text-violet-400 flex size-7 items-center justify-center rounded-lg">
                  <PlugIcon className="size-4" weight="fill" />
                </span>
                Add Activepieces
              </DialogTitle>
              <DialogDescription>
                Connects your workspace to an Activepieces automation server and discovers its
                tools. The token is encrypted at rest and never leaves Arken.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {apError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{apError}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-2">
                <Label htmlFor="ap-base">Base URL</Label>
                <Input
                  id="ap-base"
                  type="url"
                  value={apBaseUrl}
                  onChange={(e) => setApBaseUrl(e.target.value)}
                  placeholder="https://your-activepieces-host"
                />
                <p className="text-muted-foreground text-xs">
                  The base address of your Activepieces host — Arken connects to it
                  automatically.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ap-token">MCP token</Label>
                <Input
                  id="ap-token"
                  type="password"
                  value={apToken}
                  onChange={(e) => setApToken(e.target.value)}
                  placeholder="Paste your access token"
                  required
                />
                <p className="text-muted-foreground text-xs">
                  Generate an access token in your Activepieces project settings, then
                  paste it here.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="ap-project">Project ID</Label>
                  <Input
                    id="ap-project"
                    value={apProjectId}
                    onChange={(e) => setApProjectId(e.target.value)}
                    placeholder="optional"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ap-filter">Tool filter</Label>
                  <Input
                    id="ap-filter"
                    value={apFilter}
                    onChange={(e) => setApFilter(e.target.value)}
                    placeholder="/^ap_research/, read"
                  />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setApOpen(false)} disabled={apCreating}>
                Cancel
              </Button>
              <Button type="submit" disabled={apCreating || apToken.trim().length < 1}>
                {apCreating && <CircleNotchIcon className="animate-spin" />}
                Connect & discover
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="sm:max-w-2xl">
          <form onSubmit={handleAdd}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2.5">
                <span className={cn('flex size-7 items-center justify-center rounded-lg', PROVIDER_TILE[type])}>
                  {(() => {
                    const I = TYPE_META[type].icon
                    return <I className="size-4" weight="fill" />
                  })()}
                </span>
                Add tool server
              </DialogTitle>
              <DialogDescription>{TYPE_META[type].hint}</DialogDescription>
            </DialogHeader>

            <div className="space-y-5 py-4">
              {addError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{addError}</AlertDescription>
                </Alert>
              )}

              {/* Provider picker */}
              <div className="space-y-2">
                <Label>Provider</Label>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {PROVIDERS.map((p) => {
                    const I = TYPE_META[p.type].icon
                    const active = type === p.type
                    return (
                      <button
                        key={p.type}
                        type="button"
                        onClick={() => pickProvider(p.type)}
                        className={cn(
                          'flex items-center gap-2.5 rounded-xl p-2.5 text-left ring-1 transition-all',
                          active
                            ? 'bg-primary/10 ring-primary/40 shadow-sm'
                            : 'bg-background/40 ring-foreground/10 hover:bg-muted/50',
                        )}
                      >
                        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', PROVIDER_TILE[p.type])}>
                          <I className="size-4" weight="fill" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{p.label}</span>
                          <span className="text-muted-foreground block text-[11px]">{p.kind}</span>
                        </span>
                        {active && <CheckCircleIcon weight="fill" className="text-primary size-4 shrink-0" />}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Name + connection */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="mcp-name">Name</Label>
                  {isOAuth ? (
                    <div className="bg-muted/50 ring-foreground/10 flex h-9 items-center gap-2 rounded-lg px-3 ring-1">
                      <span className={cn('flex size-5 items-center justify-center rounded', PROVIDER_TILE[type])}>
                        {(() => {
                          const I = TYPE_META[type].icon
                          return <I className="size-3" weight="fill" />
                        })()}
                      </span>
                      <span className="font-mono text-sm font-medium">{CANONICAL_NAME[type]}</span>
                      <Badge className="bg-primary/10 text-primary ml-auto border-0 text-[10px]">fixed</Badge>
                    </div>
                  ) : (
                    <Input
                      id="mcp-name"
                      value={name}
                      onChange={(e) =>
                        setName(
                          e.target.value
                            .toLowerCase()
                            .replace(/[^a-z0-9_-]+/g, '-')
                            .replace(/^-+/, ''),
                        )
                      }
                      placeholder="e.g. my-http-api"
                      required
                      minLength={2}
                    />
                  )}
                  <p className="text-muted-foreground text-xs">
                    {isOAuth
                      ? 'Fixed name for this provider — agents recognize it automatically.'
                      : 'Use lowercase letters, numbers, - and _ only.'}
                  </p>
                </div>

                {type === 'HTTP' ? (
                  <div className="space-y-2">
                    <Label htmlFor="mcp-url">Base URL</Label>
                    <Input
                      id="mcp-url"
                      type="url"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="https://api.example.com"
                      required
                    />
                    <p className="text-muted-foreground text-xs">JSON requests are sent against this base URL.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Label>Connection</Label>
                    <div className="text-muted-foreground flex h-9 items-center gap-2 rounded-lg border border-dashed px-3 text-xs">
                      {isOAuth ? (
                        <>
                          <LinkIcon className="size-3.5" /> OAuth — authorize after creation
                        </>
                      ) : type === 'FILESYSTEM' ? (
                        <>
                          <FolderIcon className="size-3.5" /> Local — sandboxed to your workspace files
                        </>
                      ) : (
                        <>
                          <GlobeIcon className="size-3.5" /> Remote — no auth
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Allowed tools — toggle chips */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Allowed tools</Label>
                  <span className="text-muted-foreground text-[11px]">
                    {selectedTools.size} of {availableTools.length} enabled
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {availableTools.map((t) => {
                    const on = selectedTools.has(t)
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => toggleTool(t)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-xs ring-1 transition-colors',
                          on
                            ? 'bg-primary/10 text-primary ring-primary/30'
                            : 'text-muted-foreground ring-foreground/15 hover:bg-muted',
                        )}
                      >
                        {on ? (
                          <CheckCircleIcon weight="fill" className="size-3" />
                        ) : (
                          <span className="size-3 rounded-full border border-current opacity-40" />
                        )}
                        {humanizeToolName(t)}
                      </button>
                    )
                  })}
                </div>
                <p className="text-muted-foreground text-xs">
                  {isOAuth
                    ? 'No API keys or PATs — connect with OAuth after creation. Agents may only call enabled tools.'
                    : 'Agents may only call the tools enabled here.'}
                </p>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setAddOpen(false)} disabled={creating}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating || !canSubmit}>
                {creating && <CircleNotchIcon className="animate-spin" />}
                Add {PROVIDERS.find((p) => p.type === type)?.label ?? ''} server
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename dialog */}
      <Dialog open={renameTarget !== null} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent>
          <form onSubmit={handleRename}>
            <DialogHeader>
              <DialogTitle>Rename “{renameTarget?.name}”</DialogTitle>
              <DialogDescription>
                Agents reference this server by its name in tool calls. Renaming keeps
                the OAuth connection intact.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-4">
              {renameError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{renameError}</AlertDescription>
                </Alert>
              )}
              <Label htmlFor="rename-input">Name</Label>
              <Input
                id="rename-input"
                value={renameValue}
                onChange={(e) =>
                  setRenameValue(
                    e.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9_-]+/g, '-')
                      .replace(/^-+/, ''),
                  )
                }
                required
                minLength={2}
                autoFocus
              />
              <p className="text-muted-foreground text-xs">
                Lowercase letters, numbers, - and _.
              </p>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setRenameTarget(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  pending !== null ||
                  renameValue.trim().length < 2 ||
                  renameValue === renameTarget?.name
                }
              >
                Rename
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect and delete “{deleteTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              OAuth access is revoked with the provider (best-effort) and stored
              tokens are deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Reveal>
  )
}

export default function McpPage() {
  return (
    <Suspense>
      <McpPageInner />
    </Suspense>
  )
}

/* ---------------------------------------------------------------------------
 * Activepieces automation engine — dedicated, self-hosted instance per workspace.
 * Arken provisions and boots the container on demand; this card surfaces its
 * lifecycle (none → booting → running / error) and lets an admin (re)trigger it.
 * ------------------------------------------------------------------------ */

function ActivepiecesEngineCard({
  workspaceId,
  onViewConnectors,
}: {
  workspaceId: string
  onViewConnectors: () => void
}) {
  const [state, setState] = useState<ApProvisionState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async (): Promise<ApProvisionState | null> => {
    if (!workspaceId) return null
    // All setState below runs after an await, so the effect that calls this
    // never sets state synchronously (avoids set-state-in-effect).
    try {
      const s = await activepiecesProvisionApi.status(workspaceId)
      setState(s)
      setError(null)
      return s
    } catch (err) {
      setState(null)
      setError(err instanceof Error ? err.message : 'Unable to load engine status.')
      return null
    }
  }, [workspaceId])

  // Fetch on mount and whenever the selected workspace changes. refresh() only
  // ever sets state after an await, so this is not a synchronous cascade —
  // the rule can't see through the async callback, hence the targeted disable.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh()
  }, [refresh])

  // Poll every 3s while the container is booting, capped at ~2min so a stuck
  // boot doesn't poll forever. The dep is the status string, so refreshes that
  // keep it PENDING don't restart the interval or reset the attempt counter.
  const status = state?.status
  useEffect(() => {
    if (status !== 'PENDING') return
    let attempts = 0
    const MAX = 45 // 45 × 3s ≈ 135s
    const timer = setInterval(async () => {
      attempts += 1
      const s = await refresh()
      if (!s || s.status !== 'PENDING' || attempts >= MAX) clearInterval(timer)
    }, 3_000)
    return () => clearInterval(timer)
  }, [status, refresh])

  // Provision now / Retry both POST provision (idempotent server-side).
  // Tool discovery lives on the grid server card ("Discover tools").
  async function trigger() {
    if (!workspaceId) return
    setBusy(true)
    setError(null)
    try {
      const { status: next } = await activepiecesProvisionApi.provision(workspaceId)
      setState((prev) => ({
        status: next === 'RUNNING' ? 'RUNNING' : 'PENDING',
        toolsCount: prev?.toolsCount ?? 0,
        baseUrl: prev?.baseUrl,
        lastError: undefined,
      }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start the automation engine.')
    } finally {
      setBusy(false)
    }
  }

  const running = status === 'RUNNING'
  const pending = status === 'PENDING'
  const errored = status === 'ERROR'
  const toolsCount = state?.toolsCount ?? 0

  return (
    <div className="bg-card ring-foreground/10 relative overflow-hidden rounded-2xl p-5 ring-1">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        {/* Identity */}
        <div className="flex min-w-0 items-start gap-3.5">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
            <LightningIcon className="size-5" weight="fill" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold tracking-tight">
                Automation engine
              </h3>
              {running && (
                <Badge className="border-0 bg-emerald-500/10 font-medium text-emerald-700 dark:text-emerald-400">
                  <span className="size-1.5 rounded-full bg-current" />
                  Running
                </Badge>
              )}
              {pending && (
                <Badge className="border-0 bg-amber-500/10 font-medium text-amber-700 dark:text-amber-400">
                  <span className="size-1.5 animate-pulse rounded-full bg-current" />
                  Booting
                </Badge>
              )}
              {errored && (
                <Badge className="border-0 bg-red-500/10 font-medium text-red-700 dark:text-red-400">
                  <span className="size-1.5 rounded-full bg-current" />
                  Error
                </Badge>
              )}
              {status === 'STOPPED' && (
                <Badge className="bg-muted text-muted-foreground border-0 font-medium">
                  <span className="size-1.5 rounded-full bg-current" />
                  Stopped
                </Badge>
              )}
            </div>
            <p className="text-muted-foreground mt-1 max-w-xl text-sm">
              Runs automatically — a dedicated, self-hosted engine is provisioned for
              your workspace so agents can execute 700+ app actions. No setup required.
            </p>

            {/* Booting spinner line */}
            {pending && (
              <p className="text-muted-foreground mt-2 flex items-center gap-2 text-xs">
                <CircleNotchIcon className="size-3.5 animate-spin" />
                Booting the automation engine… (~1 min)
              </p>
            )}

            {/* Running summary + link to connectors */}
            {running && (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  {toolsCount} tool{toolsCount === 1 ? '' : 's'} available
                </span>
                <button
                  type="button"
                  onClick={onViewConnectors}
                  className="text-primary inline-flex items-center gap-1 font-medium hover:underline"
                >
                  Browse App Connectors
                  <ArrowRightIcon className="size-3.5" />
                </button>
              </div>
            )}

            {/* Error detail */}
            {errored && state?.lastError && (
              <p className="text-destructive mt-2 line-clamp-3 text-xs">
                {state.lastError}
              </p>
            )}
          </div>
        </div>

        {/* Action */}
        <div className="shrink-0">
          {state === null && !error ? (
            <Skeleton className="h-9 w-40 rounded-lg" />
          ) : running ? null : pending ? (
            <Button variant="outline" disabled>
              <CircleNotchIcon className="animate-spin" />
              Booting…
            </Button>
          ) : errored ? (
            <Button onClick={trigger} disabled={busy}>
              {busy ? <CircleNotchIcon className="animate-spin" /> : <ArrowsClockwiseIcon />}
              Retry
            </Button>
          ) : (
            /* NONE / STOPPED — auto-provision is the norm; keep only a discreet
               manual trigger for pre-existing workspaces, never a primary CTA. */
            <div className="flex flex-col items-end gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={trigger}
                disabled={busy || !workspaceId}
              >
                {busy ? <CircleNotchIcon className="animate-spin" /> : <LightningIcon weight="fill" />}
                Provision now
              </Button>
              <span className="text-muted-foreground text-[11px]">
                Provisions automatically
              </span>
            </div>
          )}
        </div>
      </div>

      {error && (
        <Alert variant="destructive" className="mt-4">
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------------------
 * App Connectors — native catalog of 720+ apps (served from a baked JSON).
 * Browsing-only in v1: the cards/detail explain the auth each app needs, but
 * actually connecting an app to run its actions is out of scope for now.
 * ------------------------------------------------------------------------ */

const CONNECTOR_PAGE_SIZE = 60

const AUTH_LABEL: Record<ConnectorAuthType, string> = {
  OAUTH2: 'OAuth2',
  SECRET_TEXT: 'API key',
  CUSTOM_AUTH: 'Custom',
  BASIC_AUTH: 'Basic',
  NONE: 'No auth',
}

const AUTH_BADGE: Record<ConnectorAuthType, string> = {
  OAUTH2: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  SECRET_TEXT: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  CUSTOM_AUTH: 'bg-violet-500/10 text-violet-700 dark:text-violet-400',
  BASIC_AUTH: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  NONE: 'bg-muted text-muted-foreground',
}

const AUTH_FILTERS: ConnectorAuthType[] = [
  'OAUTH2',
  'SECRET_TEXT',
  'CUSTOM_AUTH',
  'BASIC_AUTH',
  'NONE',
]

function prettyCategory(raw: string): string {
  return raw
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/\b\w/g, (m) => m.toUpperCase())
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  const letters = parts.slice(0, 2).map((p) => p[0]).join('')
  return letters.toUpperCase() || '?'
}

function authExplainer(c: Connector): string {
  switch (c.authType) {
    case 'OAUTH2':
      return 'Connects via OAuth2 — you authorize Arken with the provider, no secrets are copied by hand.'
    case 'SECRET_TEXT':
      return 'Requires an API key or secret token generated in the app.'
    case 'BASIC_AUTH':
      return 'Requires a username and password (HTTP Basic auth).'
    case 'CUSTOM_AUTH':
      return 'Requires custom credentials specific to this app (for example an API key plus an account domain or region).'
    case 'NONE':
      return 'No authentication required — this app works without credentials.'
  }
}

function ConnectorLogo({
  connector,
  size = 40,
}: {
  connector: Connector
  size?: number
}) {
  const [failed, setFailed] = useState(false)
  if (failed || !connector.logoUrl) {
    return (
      <div
        className="bg-muted text-muted-foreground flex shrink-0 items-center justify-center rounded-lg font-semibold"
        style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
        aria-hidden
      >
        {initialsOf(connector.displayName)}
      </div>
    )
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={connector.logoUrl}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="bg-background shrink-0 rounded-lg object-contain p-0.5 ring-1 ring-foreground/10"
      style={{ width: size, height: size }}
    />
  )
}

function EngineStatusPill({ engine }: { engine: ConnectorsStatus['engine'] }) {
  if (engine === 'RUNNING') {
    return (
      <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
        <span className="size-1.5 rounded-full bg-emerald-500" />
        Engine running
      </span>
    )
  }
  if (engine === 'PENDING') {
    return (
      <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
        <CircleNotchIcon className="size-3 animate-spin" />
        Engine starting…
      </span>
    )
  }
  if (engine === 'ERROR') {
    return (
      <span className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
        <WarningCircleIcon className="size-3.5" />
        Engine error
      </span>
    )
  }
  return (
    <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
      <span className="size-1.5 rounded-full bg-muted-foreground/40" />
      Engine provisioning…
    </span>
  )
}

function ConnectionBadge({ connected }: { connected: boolean }) {
  return connected ? (
    <Badge className="border-0 bg-emerald-500/10 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
      <CheckCircleIcon weight="fill" className="size-3" />
      Connected
    </Badge>
  ) : (
    <Badge className="border-0 bg-amber-500/10 text-[10px] font-medium text-amber-700 dark:text-amber-500">
      <span className="size-1.5 rounded-full bg-current" />
      Waiting connection
    </Badge>
  )
}

function ConnectorCard({
  connector,
  connected,
  onSelect,
}: {
  connector: Connector
  connected: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'bg-card flex flex-col rounded-2xl p-4 text-left ring-1 transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-primary/50',
        connected ? 'ring-emerald-500/30' : 'ring-foreground/10',
      )}
    >
      <div className="flex items-start gap-3">
        <ConnectorLogo connector={connector} size={40} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{connector.displayName}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <Badge className={cn('border-0 text-[10px] font-medium', AUTH_BADGE[connector.authType])}>
              {AUTH_LABEL[connector.authType]}
            </Badge>
            <ConnectionBadge connected={connected} />
          </div>
        </div>
      </div>
      <p className="text-muted-foreground mt-3 line-clamp-2 min-h-[2rem] text-xs">
        {connector.description || 'No description provided.'}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-1">
        {connector.categories.slice(0, 2).map((cat) => (
          <Badge key={cat} variant="secondary" className="text-[10px]">
            {prettyCategory(cat)}
          </Badge>
        ))}
        {connector.categories.length > 2 && (
          <span className="text-muted-foreground px-1 text-[10px]">
            +{connector.categories.length - 2}
          </span>
        )}
      </div>
      <div className="text-muted-foreground mt-3 border-t pt-2 text-[11px]">
        {connector.actionCount} action{connector.actionCount === 1 ? '' : 's'} ·{' '}
        {connector.triggerCount} trigger{connector.triggerCount === 1 ? '' : 's'}
      </div>
    </button>
  )
}

function ConnectorDetail({
  connector,
  connected,
  engine,
  baseUrl,
  workspaceId,
  onConnected,
}: {
  connector: Connector
  connected: boolean
  engine: ConnectorsStatus['engine']
  baseUrl?: string
  workspaceId: string
  /** Re-fetch connection status after a successful OAuth connect. */
  onConnected: () => Promise<unknown> | void
}) {
  const engineReady = engine === 'RUNNING' && !!baseUrl

  // One-click OAuth (OAUTH2 connectors) UI state.
  const [oauthPending, setOauthPending] = useState(false)
  const [oauthError, setOauthError] = useState<string | null>(null)
  const [oauthNotice, setOauthNotice] = useState<string | null>(null)

  // Sentinel: the user closed the popup before authorizing — a silent cancel,
  // not an error worth surfacing.
  const CANCELLED = 'arken-oauth-cancelled'

  // OAUTH2 connectors authorize entirely inside Arken: pop a centered window on
  // the provider, wait for `secrets.activepieces.com/redirect` to postMessage the
  // `code` back, then hand it to the backend which creates the connection on the
  // tenant engine (the PKCE verifier never leaves the server).
  async function connectOAuth() {
    setOauthError(null)
    setOauthNotice(null)
    setOauthPending(true)

    // Open synchronously (as blank) so the browser treats it as user-initiated
    // and doesn't block it; we navigate it to the authorize URL once we have it.
    const w = 800
    const h = 800
    const left = window.screenX + Math.max(0, (window.outerWidth - w) / 2)
    const top = window.screenY + Math.max(0, (window.outerHeight - h) / 2)
    const popup = window.open(
      'about:blank',
      `arken-oauth-${connector.name}`,
      `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`,
    )
    if (!popup) {
      setOauthPending(false)
      setOauthError('Popup blocked. Allow popups for this site, then click Connect again.')
      return
    }

    let settled = false
    let listener: ((e: MessageEvent) => void) | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let closePoll: ReturnType<typeof setInterval> | null = null
    const cleanup = () => {
      if (listener) window.removeEventListener('message', listener)
      if (timer) clearTimeout(timer)
      if (closePoll) clearInterval(closePoll)
      listener = null
      timer = null
      closePoll = null
    }

    try {
      const { authorizationUrl, redirectUrl } = await connectorsApi.oauthAuthorizeUrl(
        workspaceId,
        connector.name,
      )
      const redirectOrigin = new URL(redirectUrl).origin

      if (popup.closed) {
        // Cancelled while we were fetching the authorize URL.
        setOauthPending(false)
        return
      }
      popup.location.href = authorizationUrl

      const code = await new Promise<string>((resolve, reject) => {
        listener = (e: MessageEvent) => {
          if (e.origin !== redirectOrigin) return
          const raw = (e.data as { code?: string } | null)?.code
          if (!raw) return
          settled = true
          cleanup()
          try {
            popup.close()
          } catch {
            /* ignore */
          }
          resolve(decodeURIComponent(raw))
        }
        window.addEventListener('message', listener)

        timer = setTimeout(() => {
          if (settled) return
          settled = true
          cleanup()
          try {
            popup.close()
          } catch {
            /* ignore */
          }
          reject(new Error('Timed out waiting for authorization. Please try again.'))
        }, 120_000)

        closePoll = setInterval(() => {
          if (settled) return
          if (popup.closed) {
            settled = true
            cleanup()
            reject(new Error(CANCELLED))
          }
        }, 500)
      })

      await connectorsApi.oauthComplete(workspaceId, connector.name, code)
      await onConnected()
      setOauthNotice(`${connector.displayName} connected.`)
    } catch (err) {
      cleanup()
      if (err instanceof Error && err.message === CANCELLED) {
        // Silent: user closed the popup without authorizing.
      } else {
        setOauthError(
          err instanceof Error ? err.message : `Couldn't connect ${connector.displayName}.`,
        )
      }
    } finally {
      setOauthPending(false)
    }
  }

  // Open the engine on this app's connection page. Pop a blank tab synchronously
  // (so it isn't blocked), then navigate it. The first time this browser session
  // opens the engine we go through AP's /authenticate (establishes the session,
  // then lands on /flows); afterwards we jump straight to the app's connection
  // page (session persists). NB: window.open with 'noopener' returns null, so we
  // open without it and sever `opener` after navigating.
  function openEngine() {
    const tab = window.open('about:blank', '_blank')
    connectorsApi
      .connectUrl(workspaceId, connector.pieceName, connector.displayName)
      .then(({ url, connectionsUrl }) => {
        // Go straight to the app's connection page; fall back to /authenticate
        // (which establishes the session) if there's no direct link.
        const dest = connectionsUrl || url
        if (tab) {
          tab.opener = null
          tab.location.href = dest
        } else {
          window.location.href = dest
        }
      })
      .catch(() => {
        if (tab) tab.location.href = baseUrl ?? 'about:blank'
      })
  }
  return (
    <div className="space-y-6 px-4 pb-8">
      <p className="text-muted-foreground text-sm">
        {connector.description || 'No description provided.'}
      </p>

      {connector.categories.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Categories
          </h4>
          <div className="flex flex-wrap gap-1.5">
            {connector.categories.map((cat) => (
              <Badge key={cat} variant="secondary" className="text-[11px]">
                {prettyCategory(cat)}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {/* Connection block */}
      <div className="ring-foreground/10 rounded-xl p-4 ring-1">
        <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <LinkIcon className="size-4" />
          Connection
        </h4>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className={cn('border-0 font-medium', AUTH_BADGE[connector.authType])}>
            {AUTH_LABEL[connector.authType]}
          </Badge>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">{authExplainer(connector)}</p>

        {connector.authType === 'OAUTH2' && connector.oauth && (
          <div className="mt-3 space-y-3">
            <div>
              <div className="text-muted-foreground mb-1 text-[11px] font-medium uppercase tracking-wide">
                Scopes
              </div>
              {connector.oauth.scopes.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {connector.oauth.scopes.map((scope) => (
                    <span
                      key={scope}
                      className="bg-muted rounded-full px-2 py-0.5 font-mono text-[11px]"
                    >
                      {scope}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="text-muted-foreground text-xs">
                  Provider default scopes
                </span>
              )}
            </div>
            <details className="group">
              <summary className="text-muted-foreground hover:text-foreground cursor-pointer text-[11px] font-medium">
                Technical details
              </summary>
              <dl className="mt-2 space-y-1.5 text-[11px]">
                <div className="flex flex-col gap-0.5">
                  <dt className="text-muted-foreground">Authorize URL</dt>
                  <dd className="font-mono break-all">{connector.oauth.authUrl}</dd>
                </div>
                <div className="flex flex-col gap-0.5">
                  <dt className="text-muted-foreground">Token URL</dt>
                  <dd className="font-mono break-all">{connector.oauth.tokenUrl}</dd>
                </div>
              </dl>
            </details>
          </div>
        )}
      </div>

      {/* Counts */}
      <div className="grid grid-cols-2 gap-3">
        <div className="ring-foreground/10 rounded-xl p-3 text-center ring-1">
          <div className="text-lg font-semibold">{connector.actionCount}</div>
          <div className="text-muted-foreground text-xs">
            action{connector.actionCount === 1 ? '' : 's'}
          </div>
        </div>
        <div className="ring-foreground/10 rounded-xl p-3 text-center ring-1">
          <div className="text-lg font-semibold">{connector.triggerCount}</div>
          <div className="text-muted-foreground text-xs">
            trigger{connector.triggerCount === 1 ? '' : 's'}
          </div>
        </div>
      </div>

      {/* Connect / Manage — deep-links into this workspace's dedicated engine */}
      <div>
        {engineReady ? (
          <>
            {/* OAUTH2 apps authorize in-app via a popup; everything else (and
                managing an existing connection) deep-links into the engine. */}
            {(() => {
              const usePopup = connector.authType === 'OAUTH2' && !connected
              return (
                <>
                  <Button
                    className="w-full"
                    variant={connected ? 'outline' : 'default'}
                    disabled={oauthPending}
                    onClick={usePopup ? connectOAuth : openEngine}
                  >
                    {oauthPending ? (
                      <CircleNotchIcon className="animate-spin" />
                    ) : connected ? (
                      <CheckCircleIcon weight="fill" />
                    ) : (
                      <PlugsConnectedIcon />
                    )}
                    {oauthPending
                      ? 'Waiting for authorization…'
                      : connected
                        ? 'Manage connection'
                        : 'Connect'}
                    {!usePopup && <ArrowSquareOutIcon />}
                  </Button>
                  <p className="text-muted-foreground mt-2 text-center text-xs">
                    {usePopup
                      ? `Authorize ${connector.displayName} in a secure popup — no need to leave Arken.`
                      : `Opens your workspace's automation engine in a new tab to ${connected ? 'manage' : 'authorize'} ${connector.displayName}.`}
                  </p>
                  {oauthError && (
                    <p className="text-destructive mt-2 text-center text-xs">
                      {oauthError}{' '}
                      <button
                        type="button"
                        className="underline underline-offset-2"
                        onClick={openEngine}
                      >
                        Open in engine instead
                      </button>
                    </p>
                  )}
                  {oauthNotice && (
                    <p className="mt-2 text-center text-xs text-emerald-600 dark:text-emerald-400">
                      {oauthNotice}
                    </p>
                  )}
                </>
              )
            })()}
          </>
        ) : (
          <>
            <Button className="w-full" disabled>
              <CircleNotchIcon className={cn(engine === 'PENDING' && 'animate-spin')} />
              Engine starting…
            </Button>
            <p className="text-muted-foreground mt-2 text-center text-xs">
              {engine === 'ERROR'
                ? 'The automation engine hit an error — retry it from the Tool Servers tab.'
                : 'The automation engine is still starting. Connecting will be available once it is running.'}
            </p>
          </>
        )}
      </div>
    </div>
  )
}

function AppConnectorsSection({ workspaceId }: { workspaceId: string }) {
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [category, setCategory] = useState('all')
  const [authType, setAuthType] = useState('all')
  const [connectedOnly, setConnectedOnly] = useState(false)

  const [items, setItems] = useState<Connector[] | null>(null)
  const [total, setTotal] = useState(0)
  const [categories, setCategories] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [selected, setSelected] = useState<Connector | null>(null)

  // Per-tenant connection state (which apps are connected + engine lifecycle).
  const [status, setStatus] = useState<ConnectorsStatus | null>(null)

  // Load connection status for the selected workspace. Only ever sets state
  // after an await, so the effect that calls it never cascades synchronously.
  const refreshStatus = useCallback(async (): Promise<ConnectorsStatus | null> => {
    if (!workspaceId) return null
    try {
      const s = await connectorsApi.status(workspaceId)
      setStatus(s)
      return s
    } catch {
      // Best-effort: keep the catalog usable even if status is unavailable.
      setStatus(null)
      return null
    }
  }, [workspaceId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshStatus()
  }, [refreshStatus])

  // While the engine is booting, poll so cards flip to "Connected" and buttons
  // enable without a manual refresh. Capped so a stuck boot doesn't poll forever.
  const engineStatus = status?.engine
  useEffect(() => {
    if (engineStatus !== 'PENDING') return
    let attempts = 0
    const MAX = 45
    const timer = setInterval(async () => {
      attempts += 1
      const s = await refreshStatus()
      if (!s || s.engine !== 'PENDING' || attempts >= MAX) clearInterval(timer)
    }, 3_000)
    return () => clearInterval(timer)
  }, [engineStatus, refreshStatus])

  const connectedSet = useMemo(
    () => new Set(status?.connectedApps ?? []),
    [status],
  )
  const engine: ConnectorsStatus['engine'] = status?.engine ?? 'NONE'
  const baseUrl = status?.baseUrl
  const connectedCount = status?.connectedCount ?? 0

  // Debounce the search input (300ms) before hitting the server.
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])

  const params = useMemo(
    () => ({
      q: debounced || undefined,
      category: category === 'all' ? undefined : category,
      authType: authType === 'all' ? undefined : (authType as ConnectorAuthType),
    }),
    [debounced, category, authType],
  )

  // Tracks the params of the newest reload so a load-more that resolves after
  // a filter change can discard its now-stale page instead of mixing filter sets.
  const paramsRef = useRef(params)

  // Reload page 0 whenever a filter changes (resets the offset).
  useEffect(() => {
    paramsRef.current = params
    let cancelled = false
    const run = async () => {
      setItems(null)
      setError(null)
      try {
        const res = await connectorsApi.list({
          ...params,
          limit: CONNECTOR_PAGE_SIZE,
          offset: 0,
        })
        if (cancelled) return
        setItems(res.items)
        setTotal(res.total)
        if (res.categories.length > 0) setCategories(res.categories)
      } catch (err) {
        if (!cancelled)
          setError(err instanceof Error ? err.message : 'Unable to load connectors.')
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [params])

  const loadMore = useCallback(async () => {
    if (!items) return
    setLoadingMore(true)
    try {
      const res = await connectorsApi.list({
        ...params,
        limit: CONNECTOR_PAGE_SIZE,
        offset: items.length,
      })
      // Filters changed while this page was in flight — drop it; the reload
      // effect owns the list for the new filter set.
      if (paramsRef.current !== params) return
      setItems((prev) => [...(prev ?? []), ...res.items])
      setTotal(res.total)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load more apps.')
    } finally {
      setLoadingMore(false)
    }
  }, [items, params])

  const hasMore = items !== null && items.length < total

  // Any server-side filter active (search, category, auth type)?
  const filtersActive = Boolean(params.q || params.category || params.authType)

  // "Connected only" is a client-side filter over the already-loaded page — the
  // set of connected apps is small, so this needs no extra server round-trip.
  const display =
    items === null
      ? null
      : connectedOnly
        ? items.filter((c) => connectedSet.has(c.name))
        : items

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <MagnifyingGlassIcon className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search 720+ apps…"
            className="pl-9"
            aria-label="Search app connectors"
          />
        </div>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="w-48" aria-label="Filter by category">
            <SelectValue placeholder="Category" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {categories.map((cat) => (
              <SelectItem key={cat} value={cat}>
                {prettyCategory(cat)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={authType} onValueChange={setAuthType}>
          <SelectTrigger className="w-40" aria-label="Filter by auth type">
            <SelectValue placeholder="Auth type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All auth types</SelectItem>
            {AUTH_FILTERS.map((t) => (
              <SelectItem key={t} value={t}>
                {AUTH_LABEL[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant={connectedOnly ? 'default' : 'outline'}
          onClick={() => setConnectedOnly((v) => !v)}
          disabled={connectedCount === 0}
          title={
            connectedCount === 0
              ? 'No apps connected yet'
              : 'Show only connected apps'
          }
        >
          <CheckCircleIcon weight={connectedOnly ? 'fill' : 'regular'} />
          Connected only
        </Button>
      </div>

      {/* Summary: connected count + engine lifecycle */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <span className="text-muted-foreground">
          <span className="text-foreground font-semibold">{connectedCount}</span>{' '}
          connected
          {status !== null && (
            <>
              {' '}
              /{' '}
              <span className="text-foreground font-semibold">
                {Math.max(total, connectedCount)}
              </span>{' '}
              apps
            </>
          )}
        </span>
        <EngineStatusPill engine={engine} />
        {items !== null && (params.q || params.category || params.authType) && (
          <span className="text-muted-foreground text-xs">
            {total} match your filters
          </span>
        )}
      </div>

      {error && (
        <Alert variant="destructive">
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Grid / states */}
      {display === null ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-44 w-full rounded-2xl" />
          ))}
        </div>
      ) : display.length === 0 ? (
        <Card>
          <CardContent>
            {connectedOnly ? (
              <EmptyCta
                size="card"
                className="min-h-56"
                icon={PlugsConnectedIcon}
                title="No connected apps"
                body="None of the loaded apps are connected yet. Connect one from its detail panel."
                action={
                  <Button variant="ghost" onClick={() => setConnectedOnly(false)}>
                    Show all apps
                  </Button>
                }
              />
            ) : (
              <EmptyCta
                size="card"
                className="min-h-56"
                icon={MagnifyingGlassIcon}
                title={
                  debounced
                    ? `No apps match “${debounced}”`
                    : category !== 'all'
                      ? `No apps in ${prettyCategory(category)}`
                      : authType !== 'all'
                        ? `No ${AUTH_LABEL[authType as ConnectorAuthType]} apps`
                        : 'No apps found'
                }
                body={
                  filtersActive
                    ? 'Try a different search term, category or auth type.'
                    : 'The catalog returned no apps — try again shortly.'
                }
                action={
                  filtersActive ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setQuery('')
                        setDebounced('')
                        setCategory('all')
                        setAuthType('all')
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {display.map((connector) => (
              <ConnectorCard
                key={connector.name}
                connector={connector}
                connected={connectedSet.has(connector.name)}
                onSelect={() => setSelected(connector)}
              />
            ))}
          </div>
          {hasMore && !connectedOnly && (
            <div className="flex justify-center">
              <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? (
                  <CircleNotchIcon className="animate-spin" />
                ) : (
                  <PlusIcon />
                )}
                Load more ({items.length} of {total})
              </Button>
            </div>
          )}
        </>
      )}

      {/* Detail sheet */}
      <Sheet open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {selected && (
            <>
              <SheetHeader>
                <div className="flex items-center gap-3 pr-8">
                  <ConnectorLogo connector={selected} size={44} />
                  <div className="min-w-0">
                    <SheetTitle className="truncate text-base">
                      {selected.displayName}
                    </SheetTitle>
                    <SheetDescription>
                      {AUTH_LABEL[selected.authType]} · v{selected.version}
                    </SheetDescription>
                  </div>
                </div>
              </SheetHeader>
              <ConnectorDetail
                connector={selected}
                connected={connectedSet.has(selected.name)}
                engine={engine}
                baseUrl={baseUrl}
                workspaceId={workspaceId}
                onConnected={refreshStatus}
              />
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
