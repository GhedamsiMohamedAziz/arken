'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeftIcon,
  CircleNotchIcon,
  ListChecksIcon,
  PlayIcon,
  ProhibitIcon,
  RobotIcon,
  StopIcon,
  TerminalWindowIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { EmptyCta } from '@/components/empty-cta'
import { Reveal } from '@/components/reveal'
import {
  StatusBadge,
  formatCost,
  formatDuration,
  formatRelative,
  formatTokens,
} from '@/components/status-badge'
import {
  platformApi,
  streamRunLogs,
  type Agent,
  type Run,
  type Workspace,
} from '@/lib/platform-api'

const CUSTOM = '__custom__'
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED'])

export default function WorkspaceDetailPage() {
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const workspaceId = params.id

  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [agents, setAgents] = useState<Agent[]>([])
  const [models, setModels] = useState<string[]>([])
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [agentId, setAgentId] = useState<string>('')
  const [task, setTask] = useState('')
  const [customName, setCustomName] = useState('')
  const [customModel, setCustomModel] = useState('claude-sonnet-5')
  const [customPrompt, setCustomPrompt] = useState('')
  const [launching, setLaunching] = useState(false)

  const [activeRun, setActiveRun] = useState<Run | null>(null)
  const [logs, setLogs] = useState<string[]>([])
  const logRef = useRef<HTMLDivElement>(null)
  const [wsAction, setWsAction] = useState(false)

  const load = useCallback(async () => {
    try {
      const [wsRes, agentsRes, runsRes] = await Promise.all([
        platformApi.getWorkspace(workspaceId),
        platformApi.listAgents(workspaceId),
        platformApi.listRuns({ workspaceId, limit: 10 }),
      ])
      setWorkspace(wsRes.workspace)
      setAgents(agentsRes.agents)
      setRuns(runsRes.runs)
      // Mid-run continuity: if a run is still in flight (e.g. after navigating
      // away and back), adopt it so polling + the log stream resume.
      const inFlight = runsRes.runs.find((r) => !TERMINAL.has(r.status))
      if (inFlight) {
        setActiveRun((prev) => (prev && !TERMINAL.has(prev.status) ? prev : inFlight))
      }
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace.')
    }
  }, [workspaceId])

  useEffect(() => {
    let active = true
    Promise.all([
      platformApi.getWorkspace(workspaceId),
      platformApi.listAgents(workspaceId),
      platformApi.listRuns({ workspaceId, limit: 10 }),
    ])
      .then(([wsRes, agentsRes, runsRes]) => {
        if (!active) return
        setWorkspace(wsRes.workspace)
        setAgents(agentsRes.agents)
        setRuns(runsRes.runs)
        // Mid-run continuity: if a run is still in flight (e.g. after navigating
        // away and back), adopt it so polling + the log stream resume.
        const inFlight = runsRes.runs.find((r) => !TERMINAL.has(r.status))
        if (inFlight) {
          setActiveRun((prev) => (prev && !TERMINAL.has(prev.status) ? prev : inFlight))
        }
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load workspace.')
      })
    return () => {
      active = false
    }
  }, [workspaceId])

  // Curated model list for the custom-agent form — fetch once on mount.
  useEffect(() => {
    let active = true
    platformApi
      .listModels()
      .then(({ models }) => {
        if (active) setModels(models)
      })
      .catch(() => {
        // Non-fatal — the Select falls back to the current value only.
      })
    return () => {
      active = false
    }
  }, [])

  // Default agent selection once agents arrive.
  const firstAgentId = agents[0]?.id ?? ''
  const [defaultedAgentKey, setDefaultedAgentKey] = useState(firstAgentId)
  if (defaultedAgentKey !== firstAgentId) {
    setDefaultedAgentKey(firstAgentId)
    if (!agentId) setAgentId(firstAgentId)
  }

  // Poll the active run every 2 s until terminal; SSE feeds the log panel.
  useEffect(() => {
    if (!activeRun || TERMINAL.has(activeRun.status)) return
    const timer = setInterval(async () => {
      try {
        const { run } = await platformApi.getRun(activeRun.id)
        setActiveRun(run)
        if (TERMINAL.has(run.status)) load()
      } catch {
        // transient — keep polling
      }
    }, 2_000)
    return () => clearInterval(timer)
  }, [activeRun, load])

  // SSE log stream for the active run.
  useEffect(() => {
    if (!activeRun) return
    const runId = activeRun.id
    const stop = streamRunLogs(runId, (event) => {
      if (event.type === 'log') {
        setLogs((prev) => [...prev.slice(-499), event.line])
      } else {
        // Terminal status arrives with status only — fetch the full run so its
        // output / tokens / cost are populated (otherwise it stays "(empty output)").
        platformApi
          .getRun(runId)
          .then(({ run }) => {
            setActiveRun((prev) => (prev && prev.id === run.id ? run : prev))
            load()
          })
          .catch(() =>
            setActiveRun((prev) =>
              prev && prev.id === runId ? { ...prev, status: event.status } : prev,
            ),
          )
      }
    })
    return stop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRun?.id])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [logs])

  const isCustom = agentId === CUSTOM

  // Ensure the current value stays selectable even if it isn't in the fetched list.
  const modelOptions = useMemo(
    () => (models.includes(customModel) ? models : [customModel, ...models]),
    [models, customModel],
  )

  async function handleRun(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setLaunching(true)
    try {
      let targetAgentId = agentId
      if (isCustom) {
        const { agent } = await platformApi.createAgent(workspaceId, {
          name: customName.trim(),
          model: customModel.trim(),
          systemPrompt: customPrompt.trim(),
        })
        targetAgentId = agent.id
        setAgents((prev) => [...prev, agent])
        setAgentId(agent.id)
      }
      const { runId } = await platformApi.createRun(workspaceId, {
        agentId: targetAgentId,
        input: task.trim(),
      })
      setLogs([])
      const { run } = await platformApi.getRun(runId)
      setActiveRun(run)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start run.')
    } finally {
      setLaunching(false)
    }
  }

  async function toggleWorkspace() {
    if (!workspace) return
    setWsAction(true)
    setError(null)
    try {
      if (workspace.status === 'RUNNING') await platformApi.stopWorkspace(workspace.id)
      else await platformApi.startWorkspace(workspace.id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.')
    } finally {
      setWsAction(false)
    }
  }

  async function handleCancel() {
    if (!activeRun) return
    try {
      const { run } = await platformApi.cancelRun(activeRun.id)
      setActiveRun(run)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel run.')
    }
  }

  const runActive = activeRun !== null && !TERMINAL.has(activeRun.status)
  const workspaceRunning = workspace?.status === 'RUNNING'
  const canRun = useMemo(() => {
    if (!workspaceRunning || launching || runActive || task.trim().length === 0) return false
    if (isCustom) {
      return customName.trim().length >= 2 && customPrompt.trim().length >= 10
    }
    return agentId !== ''
  }, [workspaceRunning, launching, runActive, task, isCustom, customName, customPrompt, agentId])

  if (workspace === null && !error) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (workspace === null && error) {
    return (
      <div className="space-y-6">
        <Link
          href="/dashboard/workspaces"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm transition-colors"
        >
          <ArrowLeftIcon className="size-3.5" />
          Workspaces
        </Link>
        <Alert variant="destructive">
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </div>
    )
  }

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/dashboard/workspaces"
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm transition-colors"
          >
            <ArrowLeftIcon className="size-3.5" />
            Workspaces
          </Link>
          <div className="mt-1 flex items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{workspace?.name}</h1>
            {workspace && <StatusBadge status={workspace.status} />}
          </div>
        </div>
        {workspace && (workspace.status === 'RUNNING' || workspace.status === 'STOPPED') && (
          <Button variant="outline" onClick={toggleWorkspace} disabled={wsAction}>
            {wsAction ? (
              <CircleNotchIcon className="animate-spin" />
            ) : workspace.status === 'RUNNING' ? (
              <StopIcon />
            ) : (
              <PlayIcon />
            )}
            {workspace.status === 'RUNNING' ? 'Stop workspace' : 'Start workspace'}
          </Button>
        )}
      </div>

      {error && (
        <Alert variant="destructive">
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div data-reveal className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Run an agent */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <RobotIcon className="text-primary size-4.5" />
              Run an agent
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleRun} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="agent">Agent</Label>
                <Select value={agentId} onValueChange={setAgentId}>
                  <SelectTrigger id="agent" className="w-full">
                    <SelectValue placeholder="Choose an agent" />
                  </SelectTrigger>
                  <SelectContent>
                    {agents.map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        {agent.name} · {agent.model}
                      </SelectItem>
                    ))}
                    <SelectItem value={CUSTOM}>Custom agent…</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {isCustom && (
                <div className="space-y-4 rounded-xl border p-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="agent-name">Name</Label>
                      <Input
                        id="agent-name"
                        value={customName}
                        onChange={(e) => setCustomName(e.target.value)}
                        placeholder="e.g. Docs writer"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="agent-model">Model</Label>
                      <Select value={customModel} onValueChange={setCustomModel}>
                        <SelectTrigger id="agent-model" className="w-full">
                          <SelectValue placeholder="Choose a model" />
                        </SelectTrigger>
                        <SelectContent>
                          {modelOptions.map((model) => (
                            <SelectItem key={model} value={model}>
                              {model}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="agent-prompt">System prompt</Label>
                    <Textarea
                      id="agent-prompt"
                      rows={4}
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                      placeholder="You are…"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="task">Task</Label>
                <Textarea
                  id="task"
                  rows={4}
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
                  placeholder="Describe what the agent should do in this workspace…"
                />
              </div>

              <Button type="submit" className="w-full" disabled={!canRun}>
                {launching || runActive ? (
                  <CircleNotchIcon className="animate-spin" />
                ) : (
                  <PlayIcon />
                )}
                {runActive ? 'Run in progress…' : 'Run agent'}
              </Button>
              {!workspaceRunning && workspace && (
                <p className="text-muted-foreground text-center text-xs">
                  Start the workspace to run agents — use the button in the header above.
                </p>
              )}
            </form>
          </CardContent>
        </Card>

        {/* Live logs */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              <span className="flex items-center gap-2">
                <TerminalWindowIcon className="text-primary size-4.5" />
                Live logs
                {activeRun && <StatusBadge status={activeRun.status} />}
              </span>
              {runActive && (
                <Button variant="ghost" size="xs" onClick={handleCancel}>
                  <ProhibitIcon />
                  Cancel
                </Button>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div
              ref={logRef}
              role="log"
              aria-live="polite"
              aria-label="Live run logs"
              className="bg-foreground text-background h-72 overflow-y-auto rounded-xl p-4 font-mono text-xs leading-relaxed"
            >
              {logs.length === 0 ? (
                <span className="text-background/60">
                  {runActive ? 'Waiting for output…' : 'Run an agent to see its logs here.'}
                </span>
              ) : (
                logs.map((line, i) => (
                  <div key={i} className="whitespace-pre-wrap break-all">
                    {line}
                  </div>
                ))
              )}
            </div>
            {activeRun && TERMINAL.has(activeRun.status) && (
              <div className="bg-muted/50 mt-3 max-h-48 overflow-y-auto rounded-xl p-4 text-sm whitespace-pre-wrap">
                <span className="text-muted-foreground mb-1 block text-xs font-medium uppercase">
                  {activeRun.status === 'SUCCEEDED' ? 'Output' : 'Error'}
                </span>
                {activeRun.status === 'SUCCEEDED'
                  ? activeRun.output || '(empty output)'
                  : activeRun.errorMessage || 'No error details.'}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Run history */}
      <Card data-reveal>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-base">Run history</CardTitle>
            <Button variant="ghost" size="sm" asChild>
              <Link href={`/dashboard/runs?workspaceId=${workspaceId}`}>View all</Link>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {runs === null ? (
            <Skeleton className="h-24 w-full" />
          ) : runs.length === 0 ? (
            <EmptyCta
              icon={ListChecksIcon}
              title="No runs yet"
              body="Use the Run an agent form above — every execution in this workspace lands here."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agent</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Duration</TableHead>
                  <TableHead>Tokens</TableHead>
                  <TableHead>Cost</TableHead>
                  <TableHead>Started</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((run) => (
                  <TableRow
                    key={run.id}
                    className="cursor-pointer"
                    onClick={() => router.push(`/dashboard/runs/${run.id}`)}
                  >
                    <TableCell>
                      <Link
                        href={`/dashboard/runs/${run.id}`}
                        className="font-medium hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {run.agentName}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={run.status} />
                    </TableCell>
                    <TableCell>{formatDuration(run.startedAt, run.finishedAt)}</TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {formatTokens(run.inputTokens + run.outputTokens)}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {formatCost(run.costUsd)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRelative(run.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Reveal>
  )
}
