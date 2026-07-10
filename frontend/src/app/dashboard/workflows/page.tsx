'use client'

import { Suspense, useCallback, useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowClockwiseIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CircleNotchIcon,
  CubeIcon,
  FlowArrowIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
  WarningCircleIcon,
  XIcon,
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
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
import { Reveal } from '@/components/reveal'
import { StatusBadge, formatCost, formatRelative } from '@/components/status-badge'
import {
  phase2Api,
  platformApi,
  type StepCondition,
  type Workflow,
  type WorkflowExecution,
  type Workspace,
} from '@/lib/platform-api'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'

const AGENT_TYPES = ['PLANNER', 'DEVELOPER', 'QA', 'REVIEWER', 'MARKETING'] as const

interface DraftStep {
  agentType: (typeof AGENT_TYPES)[number]
  inputTemplate: string
  /** Preserved through edits (no UI control yet); new steps default false. */
  requiresApproval?: boolean
  /** C4: only run this step when the predicate holds; else skip it. */
  condition?: StepCondition | null
}

const CONDITION_OPS: { value: StepCondition['operator']; label: string; needsValue: boolean }[] = [
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'not_contains', label: 'does not contain', needsValue: true },
  { value: 'equals', label: 'equals', needsValue: true },
  { value: 'not_equals', label: 'does not equal', needsValue: true },
  { value: 'is_not_empty', label: 'is not empty', needsValue: false },
  { value: 'is_empty', label: 'is empty', needsValue: false },
]

function WorkflowsPageInner() {
  const router = useRouter()
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null)
  const [executions, setExecutions] = useState<WorkflowExecution[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [steps, setSteps] = useState<DraftStep[]>([
    { agentType: 'DEVELOPER', inputTemplate: '{{input}}' },
  ])
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  // null → create mode; a workflow id → editing that workflow.
  const [editId, setEditId] = useState<string | null>(null)

  const [runTarget, setRunTarget] = useState<Workflow | null>(null)
  const [runInput, setRunInput] = useState('')
  const [launching, setLaunching] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)

  const [deleteTarget, setDeleteTarget] = useState<Workflow | null>(null)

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
      const [wf, ex] = await Promise.all([
        phase2Api.listWorkflows(workspaceId),
        phase2Api.listExecutions({ workspaceId, limit: 10 }),
      ])
      setWorkflows(wf.workflows)
      setExecutions(ex.executions)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workflows.')
    }
  }, [workspaceId])

  // Reset the skeleton at render time when the workspace changes (load is
  // reused elsewhere — refresh button, polling, post-mutation reloads — so it
  // stays as-is above; this effect duplicates the initial fetch on change).
  const workspaceKey = workspaceId ?? ''
  const [loadedWorkspaceKey, setLoadedWorkspaceKey] = useState(workspaceKey)
  if (loadedWorkspaceKey !== workspaceKey) {
    setLoadedWorkspaceKey(workspaceKey)
    setWorkflows(null)
    setExecutions(null)
  }

  useEffect(() => {
    if (!workspaceId) return
    let active = true
    Promise.all([
      phase2Api.listWorkflows(workspaceId),
      phase2Api.listExecutions({ workspaceId, limit: 10 }),
    ])
      .then(([wf, ex]) => {
        if (!active) return
        setWorkflows(wf.workflows)
        setExecutions(ex.executions)
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load workflows.')
      })
    return () => {
      active = false
    }
  }, [workspaceId])

  // Refresh while an execution is active.
  useEffect(() => {
    const active = executions?.some((e) => e.status === 'PENDING' || e.status === 'RUNNING')
    if (!active) return
    const timer = setInterval(load, 3_000)
    return () => clearInterval(timer)
  }, [executions, load])

  function moveStep(index: number, delta: number) {
    setSteps((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function openCreate() {
    setEditId(null)
    setName('')
    setDescription('')
    setSteps([{ agentType: 'DEVELOPER', inputTemplate: '{{input}}' }])
    setCreateError(null)
    setCreateOpen(true)
  }

  function openEditWorkflow(wf: Workflow) {
    setEditId(wf.id)
    setName(wf.name)
    setDescription(wf.description ?? '')
    setSteps(
      wf.steps
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((s) => ({
          agentType: s.agentType as DraftStep['agentType'],
          inputTemplate: s.inputTemplate,
          requiresApproval: s.requiresApproval,
          condition: s.condition ?? null,
        })),
    )
    setCreateError(null)
    setCreateOpen(true)
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setCreateError(null)
    setCreating(true)
    const payload = {
      name: name.trim(),
      description: description.trim() || undefined,
      steps: steps.map((s, i) => ({
        order: i + 1,
        agentType: s.agentType,
        inputTemplate: s.inputTemplate,
        requiresApproval: s.requiresApproval,
        condition: s.condition ?? null,
      })),
    }
    try {
      if (editId) {
        await phase2Api.updateWorkflow(editId, payload)
      } else {
        await phase2Api.createWorkflow(workspaceId, payload)
      }
      setCreateOpen(false)
      await load()
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : `Unable to ${editId ? 'update' : 'create'} workflow.`,
      )
    } finally {
      setCreating(false)
    }
  }

  async function handleRun(e: FormEvent) {
    e.preventDefault()
    if (!runTarget) return
    setRunError(null)
    setLaunching(true)
    try {
      const { executionId } = await phase2Api.createExecution(runTarget.id, runInput.trim())
      setRunTarget(null)
      setRunInput('')
      router.push(`/dashboard/workflows/executions/${executionId}`)
    } catch (err) {
      // Keep the dialog open so the typed input isn't lost.
      setRunError(err instanceof Error ? err.message : 'Unable to start execution.')
    } finally {
      setLaunching(false)
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    try {
      await phase2Api.deleteWorkflow(deleteTarget.id)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete workflow.')
    }
  }

  const noWorkspace = workspaces !== null && workspaces.length === 0

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Sequential multi-agent pipelines — each step feeds the next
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
          <Button
            variant="outline"
            size="icon"
            aria-label="Refresh"
            disabled={refreshing || !workspaceId}
            onClick={async () => {
              setRefreshing(true)
              await load()
              setRefreshing(false)
            }}
          >
            {refreshing ? <CircleNotchIcon className="animate-spin" /> : <ArrowClockwiseIcon />}
          </Button>
          <Button onClick={openCreate} disabled={!workspaceId}>
            <PlusIcon />
            Create workflow
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card data-reveal>
        <CardHeader>
          <CardTitle className="text-base">Definitions</CardTitle>
        </CardHeader>
        <CardContent>
          {noWorkspace ? (
            <div className="flex min-h-40 flex-col items-center justify-center gap-1 text-center">
              <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
                <CubeIcon className="size-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold">No workspaces yet</h2>
              <p className="text-muted-foreground mt-1 max-w-sm text-sm">
                Create a workspace to build and run multi-agent workflows.
              </p>
              <Button className="mt-4" asChild>
                <Link href="/dashboard/workspaces">
                  <PlusIcon />
                  Create a workspace
                </Link>
              </Button>
            </div>
          ) : workflows === null ? (
            <Skeleton className="h-24 w-full" />
          ) : workflows.length === 0 ? (
            <div className="flex min-h-40 flex-col items-center justify-center gap-1 text-center">
              <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
                <FlowArrowIcon className="size-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold">No workflows yet</h2>
              <p className="text-muted-foreground mt-1 max-w-sm text-sm">
                Create a workflow to chain agents into a sequential pipeline — each step feeds
                the next.
              </p>
              <Button
                className="mt-4"
                onClick={openCreate}
                disabled={!workspaceId}
              >
                <PlusIcon />
                Create workflow
              </Button>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Steps</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {workflows.map((wf) => (
                  <TableRow key={wf.id}>
                    <TableCell>
                      <span className="font-medium">{wf.name}</span>
                      {wf.description && (
                        <p className="text-muted-foreground mt-0.5 max-w-md truncate text-xs">
                          {wf.description}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1 text-xs">
                        {wf.steps.map((s, i) => (
                          <span key={s.order} className="flex items-center gap-1">
                            {i > 0 && <span className="text-muted-foreground">→</span>}
                            <span className="bg-muted rounded-full px-2 py-0.5">
                              {s.agentType.toLowerCase()}
                            </span>
                          </span>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRelative(wf.createdAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          onClick={() => {
                            setRunTarget(wf)
                            setRunInput('')
                          }}
                        >
                          <PlayIcon />
                          Run
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Edit"
                          onClick={() => openEditWorkflow(wf)}
                        >
                          <PencilSimpleIcon />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Delete"
                          className="text-destructive hover:text-destructive"
                          onClick={() => setDeleteTarget(wf)}
                        >
                          <TrashIcon />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card data-reveal>
        <CardHeader>
          <CardTitle className="text-base">Recent executions</CardTitle>
        </CardHeader>
        <CardContent>
          {noWorkspace ? (
            <p className="text-muted-foreground py-8 text-center text-sm">
              Executions appear here once you create a workspace and run a workflow.
            </p>
          ) : executions === null ? (
            <Skeleton className="h-24 w-full" />
          ) : executions.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-sm">
              No executions yet — run a workflow above.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Workflow</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Step</TableHead>
                  <TableHead>Cost</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {executions.map((exec) => {
                  const stepCount = workflows?.find((w) => w.id === exec.workflowId)?.steps
                    .length
                  const step = exec.currentStepOrder ?? exec.failedStepOrder
                  return (
                  <TableRow
                    key={exec.id}
                    className="cursor-pointer"
                    onClick={() => router.push(`/dashboard/workflows/executions/${exec.id}`)}
                  >
                    <TableCell>
                      <Link
                        href={`/dashboard/workflows/executions/${exec.id}`}
                        className="font-medium hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {exec.workflowName}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={exec.status} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {step === null || step === undefined
                        ? '—'
                        : stepCount
                          ? `${step} / ${stepCount}`
                          : step}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {formatCost(exec.totalCostUsd)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRelative(exec.createdAt)}
                    </TableCell>
                  </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Create dialog with step builder */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <form onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle>{editId ? 'Edit workflow' : 'Create workflow'}</DialogTitle>
              <DialogDescription>
                Steps run in order. Templates support {'{{input}}'} and{' '}
                {'{{previous.output}}'}.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {createError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{createError}</AlertDescription>
                </Alert>
              )}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="wf-name">Name</Label>
                  <Input
                    id="wf-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    minLength={2}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="wf-desc">Description</Label>
                  <Input
                    id="wf-desc"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Optional"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <Label>Steps ({steps.length}/10)</Label>
                {steps.map((step, i) => (
                  <div key={i} className="space-y-2 rounded-xl border p-3">
                    <div className="flex items-center gap-2">
                      <span className="bg-primary/10 text-primary flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                        {i + 1}
                      </span>
                      <Select
                        value={step.agentType}
                        onValueChange={(v) =>
                          setSteps((prev) =>
                            prev.map((s, j) =>
                              j === i ? { ...s, agentType: v as DraftStep['agentType'] } : s,
                            ),
                          )
                        }
                      >
                        <SelectTrigger className="w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {AGENT_TYPES.map((t) => (
                            <SelectItem key={t} value={t}>
                              {t.charAt(0) + t.slice(1).toLowerCase()}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="ml-auto flex gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Move up"
                          disabled={i === 0}
                          onClick={() => moveStep(i, -1)}
                        >
                          <ArrowUpIcon />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Move down"
                          disabled={i === steps.length - 1}
                          onClick={() => moveStep(i, 1)}
                        >
                          <ArrowDownIcon />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Remove step"
                          disabled={steps.length === 1}
                          onClick={() => setSteps((prev) => prev.filter((_, j) => j !== i))}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    </div>
                    <Textarea
                      rows={3}
                      value={step.inputTemplate}
                      onChange={(e) =>
                        setSteps((prev) =>
                          prev.map((s, j) =>
                            j === i ? { ...s, inputTemplate: e.target.value } : s,
                          ),
                        )
                      }
                      placeholder="Step input — use {{input}} and {{previous.output}}"
                      required
                    />
                    {step.condition ? (
                      <div className="bg-muted/30 flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2">
                        <span className="text-muted-foreground shrink-0 text-xs font-medium">Only run if</span>
                        <Select
                          value={step.condition.source}
                          onValueChange={(v) =>
                            setSteps((prev) =>
                              prev.map((s, j) =>
                                j === i && s.condition
                                  ? { ...s, condition: { ...s.condition, source: v as StepCondition['source'] } }
                                  : s,
                              ),
                            )
                          }
                        >
                          <SelectTrigger className="h-8 w-40 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="previous">previous output</SelectItem>
                            <SelectItem value="input">workflow input</SelectItem>
                          </SelectContent>
                        </Select>
                        <Select
                          value={step.condition.operator}
                          onValueChange={(v) =>
                            setSteps((prev) =>
                              prev.map((s, j) =>
                                j === i && s.condition
                                  ? { ...s, condition: { ...s.condition, operator: v as StepCondition['operator'] } }
                                  : s,
                              ),
                            )
                          }
                        >
                          <SelectTrigger className="h-8 w-44 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CONDITION_OPS.map((o) => (
                              <SelectItem key={o.value} value={o.value}>
                                {o.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {CONDITION_OPS.find((o) => o.value === step.condition!.operator)?.needsValue && (
                          <Input
                            value={step.condition.value ?? ''}
                            onChange={(e) =>
                              setSteps((prev) =>
                                prev.map((s, j) =>
                                  j === i && s.condition
                                    ? { ...s, condition: { ...s.condition, value: e.target.value } }
                                    : s,
                                ),
                              )
                            }
                            placeholder="value"
                            className="h-8 w-40 text-xs"
                          />
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-muted-foreground ml-auto h-8 text-xs"
                          onClick={() =>
                            setSteps((prev) => prev.map((s, j) => (j === i ? { ...s, condition: null } : s)))
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-muted-foreground w-fit text-xs"
                        onClick={() =>
                          setSteps((prev) =>
                            prev.map((s, j) =>
                              j === i
                                ? { ...s, condition: { source: 'previous', operator: 'contains', value: '' } }
                                : s,
                            ),
                          )
                        }
                      >
                        <PlusIcon className="size-3" />
                        Add condition
                      </Button>
                    )}
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={steps.length >= 10}
                  onClick={() =>
                    setSteps((prev) => [
                      ...prev,
                      { agentType: 'DEVELOPER', inputTemplate: '{{previous.output}}' },
                    ])
                  }
                >
                  <PlusIcon />
                  Add step
                </Button>
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setCreateOpen(false)}
                disabled={creating}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={creating || name.trim().length < 2}>
                {creating && <CircleNotchIcon className="animate-spin" />}
                {editId ? 'Save changes' : 'Create'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Run dialog */}
      <Dialog
        open={runTarget !== null}
        onOpenChange={(o) => {
          if (!o) {
            setRunTarget(null)
            setRunError(null)
          }
        }}
      >
        <DialogContent>
          <form onSubmit={handleRun}>
            <DialogHeader>
              <DialogTitle>Run “{runTarget?.name}”</DialogTitle>
              <DialogDescription>
                This input is available to steps as {'{{input}}'}.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-4">
              {runError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{runError}</AlertDescription>
                </Alert>
              )}
              <Label htmlFor="run-input">Input</Label>
              <Textarea
                id="run-input"
                rows={4}
                value={runInput}
                onChange={(e) => setRunInput(e.target.value)}
                placeholder="Describe the feature or task…"
                required
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRunTarget(null)}
                disabled={launching}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={launching || runInput.trim().length === 0}>
                {launching ? <CircleNotchIcon className="animate-spin" /> : <PlayIcon />}
                Run workflow
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the workflow and its step definitions. This cannot
              be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Reveal>
  )
}

export default function WorkflowsPage() {
  return (
    <Suspense>
      <WorkflowsPageInner />
    </Suspense>
  )
}
