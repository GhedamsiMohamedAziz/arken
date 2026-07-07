'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  CircleNotchIcon,
  CodeIcon,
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
import { Reveal } from '@/components/reveal'
import { formatRelative } from '@/components/status-badge'
import { platformApi, type Agent, type Workspace } from '@/lib/platform-api'
import { cn } from '@/lib/utils'

const TYPE_STYLE: Record<string, string> = {
  PLANNER: 'bg-violet-500/10 text-violet-700 dark:text-violet-400',
  DEVELOPER: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  QA: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  REVIEWER: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  MARKETING: 'bg-pink-500/10 text-pink-700 dark:text-pink-400',
  CUSTOM: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
}

export default function AgentsPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useState('')
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [editing, setEditing] = useState<Agent | null>(null)
  const [viewing, setViewing] = useState<Agent | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null)

  const [form, setForm] = useState({ name: '', model: 'claude-sonnet-4-6', systemPrompt: '' })
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => {
        setWorkspaces(workspaces)
        if (workspaces.length > 0) setWorkspaceId((prev) => prev || workspaces[0].id)
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'Unable to load workspaces.'),
      )
  }, [])

  const load = useCallback(async () => {
    if (!workspaceId) return
    try {
      const { agents } = await platformApi.listAgents(workspaceId)
      setAgents(agents)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load agents.')
    }
  }, [workspaceId])

  useEffect(() => {
    setAgents(null)
    load()
  }, [load])

  function openCreate() {
    setForm({ name: '', model: 'claude-sonnet-4-6', systemPrompt: '' })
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

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Agents</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            The AI agents available in each workspace — edit their prompts or add your own
          </p>
        </div>
        <div className="flex gap-2">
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
          <Button onClick={openCreate} disabled={!workspaceId}>
            <PlusIcon />
            Custom agent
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
        <CardContent>
          {agents === null ? (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : agents.length === 0 ? (
            <div className="flex min-h-64 flex-col items-center justify-center gap-1 text-center">
              <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
                <RobotIcon className="size-6" />
              </div>
              <p className="text-muted-foreground mt-3 text-sm">No agents in this workspace.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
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
                        {agent.type.toLowerCase()}
                      </Badge>
                    </TableCell>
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
                          disabled={pending !== null}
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
                            disabled={pending !== null}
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
                  {viewing.type.toLowerCase()}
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
            {viewing && (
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
              <div className="grid gap-4 sm:grid-cols-2">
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
                  <Input
                    id="ag-model"
                    value={form.model}
                    onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                    required
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ag-prompt">System prompt</Label>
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
                  Arken automatically prepends the platform context, the agent's role, and its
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
      <AlertDialog open={deleteTarget !== null} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the custom agent from this workspace. Agents with run history are
              kept for traceability and can&apos;t be deleted.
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
