'use client'

import { Suspense, useCallback, useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import {
  ArrowClockwiseIcon,
  CircleNotchIcon,
  CodeIcon,
  CubeIcon,
  PencilSimpleIcon,
  PlusIcon,
  RobotIcon,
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
import { EmptyCta } from '@/components/empty-cta'
import { Reveal } from '@/components/reveal'
import { formatRelative } from '@/components/status-badge'
import { platformApi, type Agent, type Workspace } from '@/lib/platform-api'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { cn } from '@/lib/utils'

const TYPE_STYLE: Record<string, string> = {
  PLANNER: 'bg-violet-500/10 text-violet-700 dark:text-violet-400',
  DEVELOPER: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  QA: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  REVIEWER: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  MARKETING: 'bg-pink-500/10 text-pink-700 dark:text-pink-400',
  CUSTOM: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
}

const TYPE_LABEL: Record<string, string> = {
  PLANNER: 'Planner',
  DEVELOPER: 'Developer',
  QA: 'QA',
  REVIEWER: 'Reviewer',
  MARKETING: 'Marketing',
  CUSTOM: 'Custom',
}

const ALL_WORKSPACES = '__all__'

function AgentsPageInner() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)
  // Tenant-wide view is tracked separately so it never flows through the
  // workspace-selection hook (which only accepts real workspace ids).
  const [allWorkspaces, setAllWorkspaces] = useState(false)
  const [models, setModels] = useState<string[] | null>(null)
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [editing, setEditing] = useState<Agent | null>(null)
  const [viewing, setViewing] = useState<Agent | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null)

  const [form, setForm] = useState({ name: '', model: 'claude-sonnet-5', systemPrompt: '' })
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'Unable to load workspaces.'),
      )
  }, [])

  // Curated model catalog — fetched once; forms fall back gracefully if it fails.
  useEffect(() => {
    platformApi
      .listModels()
      .then(({ models }) => setModels(models))
      .catch(() => setModels([]))
  }, [])

  const load = useCallback(async () => {
    try {
      if (allWorkspaces) {
        const { agents } = await platformApi.listAllAgents()
        setAgents(agents)
      } else {
        if (!workspaceId) return
        const { agents } = await platformApi.listAgents(workspaceId)
        setAgents(agents)
      }
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load agents.')
    }
  }, [workspaceId, allWorkspaces])

  // Reset the skeleton synchronously (during render) whenever the query
  // changes, then fetch inside the effect below so setState there always
  // lands after an await — see recipe in the fix for react-hooks/set-state-in-effect.
  const queryKey = `${workspaceId ?? ''}:${allWorkspaces}`
  const [loadedKey, setLoadedKey] = useState(queryKey)
  if (loadedKey !== queryKey) {
    setLoadedKey(queryKey)
    setAgents(null)
  }

  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        if (allWorkspaces) {
          const { agents } = await platformApi.listAllAgents()
          if (!active) return
          setAgents(agents)
        } else {
          if (!workspaceId) return
          const { agents } = await platformApi.listAgents(workspaceId)
          if (!active) return
          setAgents(agents)
        }
        if (active) setError(null)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load agents.')
      }
    })()
    return () => {
      active = false
    }
  }, [workspaceId, allWorkspaces])

  function openCreate() {
    setForm({ name: '', model: 'claude-sonnet-5', systemPrompt: '' })
    setFormError(null)
    setCreateOpen(true)
  }

  function openEdit(agent: Agent) {
    setEditing(agent)
    setForm({ name: agent.name, model: agent.model, systemPrompt: agent.systemPrompt })
    setFormError(null)
  }

  async function submitForm(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    setPending('form')
    try {
      if (editing) {
        await platformApi.updateAgent(editing.id, {
          name: form.name.trim(),
          model: form.model.trim(),
          systemPrompt: form.systemPrompt.trim(),
        })
        setEditing(null)
      } else {
        await platformApi.createAgent(workspaceId, {
          name: form.name.trim(),
          model: form.model.trim(),
          systemPrompt: form.systemPrompt.trim(),
        })
        setCreateOpen(false)
      }
      await load()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save agent.')
    } finally {
      setPending(null)
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    setPending(deleteTarget.id)
    try {
      await platformApi.deleteAgent(deleteTarget.id)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete agent.')
    } finally {
      setPending(null)
    }
  }

  const formValid =
    form.name.trim().length >= 2 &&
    form.model.trim().length >= 1 &&
    form.systemPrompt.trim().length >= 10

  const noWorkspace = workspaces !== null && workspaces.length === 0
  const deleting = deleteTarget !== null && pending === deleteTarget.id

  // Curated catalog, but always keep the current value selectable so a legacy
  // model that's no longer in the catalog stays visible and doesn't reset.
  const catalog = models ?? []
  const modelOptions =
    form.model && !catalog.includes(form.model) ? [form.model, ...catalog] : catalog

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Agents</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            The AI agents available in each workspace — edit their prompts or add your own
          </p>
        </div>
        {!noWorkspace && (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={allWorkspaces ? ALL_WORKSPACES : workspaceId}
              onValueChange={(value) => {
                if (value === ALL_WORKSPACES) {
                  setAllWorkspaces(true)
                } else {
                  setAllWorkspaces(false)
                  setWorkspaceId(value)
                }
              }}
            >
              <SelectTrigger className="w-48" aria-label="Workspace">
                <SelectValue placeholder="Workspace" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_WORKSPACES}>All workspaces</SelectItem>
                {(workspaces ?? []).map((ws) => (
                  <SelectItem key={ws.id} value={ws.id}>
                    {ws.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {allWorkspaces ? (
              <p className="text-muted-foreground text-xs">
                Pick a single workspace to add or edit agents.
              </p>
            ) : (
              <Button onClick={openCreate} disabled={!workspaceId}>
                <PlusIcon />
                Custom agent
              </Button>
            )}
          </div>
        )}
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card data-reveal>
        <CardContent>
          {noWorkspace ? (
            <EmptyCta
              size="card"
              className="min-h-64"
              icon={CubeIcon}
              title="No workspaces yet"
              body="Create a workspace to add and manage your AI agents."
              action={
                <Button asChild>
                  <Link href="/dashboard/workspaces">
                    <PlusIcon />
                    Create a workspace
                  </Link>
                </Button>
              }
            />
          ) : agents === null ? (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : agents.length === 0 ? (
            <EmptyCta
              size="card"
              className="min-h-64"
              icon={RobotIcon}
              title="No agents yet"
              body={
                allWorkspaces
                  ? 'No agents in any workspace yet. Pick a single workspace to add one.'
                  : 'Add a custom agent to this workspace to give it a role and system prompt.'
              }
              action={
                allWorkspaces ? undefined : (
                  <Button onClick={openCreate}>
                    <PlusIcon />
                    Custom agent
                  </Button>
                )
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  {allWorkspaces && <TableHead>Workspace</TableHead>}
                  <TableHead>Model</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {agents.map((agent) => (
                  <TableRow key={agent.id}>
                    <TableCell>
                      <button
                        type="button"
                        className="font-medium hover:underline"
                        onClick={() => setViewing(agent)}
                      >
                        {agent.name}
                      </button>
                      <p className="text-muted-foreground mt-0.5 max-w-md truncate text-xs">
                        {agent.systemPrompt.split('\n')[0]}
                      </p>
                    </TableCell>
                    <TableCell>
                      <Badge className={cn('border-0 font-medium', TYPE_STYLE[agent.type])}>
                        {TYPE_LABEL[agent.type] ?? agent.type}
                      </Badge>
                    </TableCell>
                    {allWorkspaces && (
                      <TableCell>
                        {agent.workspaceName ? (
                          <Link
                            href={`/dashboard/workspaces/${agent.workspaceId}`}
                            className="hover:underline"
                          >
                            {agent.workspaceName}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    )}
                    <TableCell className="font-mono text-xs">{agent.model}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRelative(agent.createdAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="View prompt"
                          onClick={() => setViewing(agent)}
                        >
                          <CodeIcon />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Edit"
                          disabled={pending !== null || allWorkspaces}
                          onClick={() => openEdit(agent)}
                        >
                          <PencilSimpleIcon />
                        </Button>
                        {agent.type === 'CUSTOM' && (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Delete"
                            className="text-destructive hover:text-destructive"
                            disabled={pending !== null || allWorkspaces}
                            onClick={() => setDeleteTarget(agent)}
                          >
                            <TrashIcon />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* View prompt */}
      <Dialog open={viewing !== null} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {viewing?.name}
              {viewing && (
                <Badge className={cn('border-0', TYPE_STYLE[viewing.type])}>
                  {TYPE_LABEL[viewing.type] ?? viewing.type}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription>
              System prompt · model {viewing?.model}. Layers (Arken context, role, live tools)
              are added automatically at run time.
            </DialogDescription>
          </DialogHeader>
          <div className="bg-muted/50 max-h-[55vh] overflow-y-auto rounded-xl p-4 text-sm whitespace-pre-wrap">
            {viewing?.systemPrompt}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setViewing(null)}>
              Close
            </Button>
            {viewing && !allWorkspaces && (
              <Button
                onClick={() => {
                  const a = viewing
                  setViewing(null)
                  openEdit(a)
                }}
              >
                <PencilSimpleIcon />
                Edit
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create / Edit */}
      <Dialog
        open={createOpen || editing !== null}
        onOpenChange={(o) => {
          if (!o) {
            setCreateOpen(false)
            setEditing(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <form onSubmit={submitForm}>
            <DialogHeader>
              <DialogTitle>{editing ? `Edit "${editing.name}"` : 'New custom agent'}</DialogTitle>
              <DialogDescription>
                {editing
                  ? 'Changes apply to future runs in this workspace.'
                  : 'A custom agent for this workspace. Give it a clear role in the system prompt.'}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {formError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="ag-name">Name</Label>
                  <Input
                    id="ag-name"
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    required
                    minLength={2}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ag-model">Model</Label>
                  <Select
                    value={form.model}
                    onValueChange={(value) => setForm((f) => ({ ...f, model: value }))}
                  >
                    <SelectTrigger id="ag-model" className="w-full font-mono text-xs">
                      <SelectValue placeholder="Select a model" />
                    </SelectTrigger>
                    <SelectContent>
                      {modelOptions.map((model) => (
                        <SelectItem key={model} value={model} className="font-mono text-xs">
                          {model}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="ag-prompt">System prompt</Label>
                  {/* Only for template-backed agents whose prompt has been edited —
                      restores the seeded default; never auto-overwrites. */}
                  {editing &&
                    editing.defaultSystemPrompt &&
                    form.systemPrompt.trim() !== editing.defaultSystemPrompt.trim() && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          setForm((f) => ({ ...f, systemPrompt: editing.defaultSystemPrompt }))
                        }
                      >
                        <ArrowClockwiseIcon />
                        Reset to default
                      </Button>
                    )}
                </div>
                <Textarea
                  id="ag-prompt"
                  rows={10}
                  value={form.systemPrompt}
                  onChange={(e) => setForm((f) => ({ ...f, systemPrompt: e.target.value }))}
                  placeholder="You are… Describe the agent's role, principles, and output contract."
                  required
                  className="font-mono text-xs"
                />
                <p className="text-muted-foreground text-xs">
                  Arken automatically prepends the platform context, the agent&apos;s role, and its
                  live tool list — write only the role-specific instructions here.
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setCreateOpen(false)
                  setEditing(null)
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={pending === 'form' || !formValid}>
                {pending === 'form' && <CircleNotchIcon className="animate-spin" />}
                {editing ? 'Save changes' : 'Create agent'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => {
          if (!o && !deleting) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the custom agent from this workspace. Agents with run history are
              kept for traceability and can&apos;t be deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault()
                handleDelete()
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting && <CircleNotchIcon className="animate-spin" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Reveal>
  )
}

export default function AgentsPage() {
  return (
    <Suspense>
      <AgentsPageInner />
    </Suspense>
  )
}
