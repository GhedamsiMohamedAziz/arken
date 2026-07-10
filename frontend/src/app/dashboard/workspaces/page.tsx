'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import {
  ArrowSquareOutIcon,
  CircleNotchIcon,
  CubeIcon,
  PlayIcon,
  PlusIcon,
  StopIcon,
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
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { EmptyCta } from '@/components/empty-cta'
import { Reveal } from '@/components/reveal'
import { StatusBadge, formatRelative } from '@/components/status-badge'
import { platformApi, type Workspace } from '@/lib/platform-api'

export default function WorkspacesPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await platformApi.listWorkspaces()
      setWorkspaces(res.workspaces)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspaces.')
    }
  }, [])

  useEffect(() => {
    let active = true
    platformApi
      .listWorkspaces()
      .then((res) => {
        if (!active) return
        setWorkspaces(res.workspaces)
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load workspaces.')
      })
    return () => {
      active = false
    }
  }, [])

  // Poll every 3 s while any workspace is CREATING (10 s otherwise).
  useEffect(() => {
    const anyCreating = workspaces?.some((w) => w.status === 'CREATING') ?? false
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = setInterval(load, anyCreating ? 3_000 : 10_000)
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [workspaces, load])

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    setCreateError(null)
    setCreating(true)
    try {
      await platformApi.createWorkspace(name.trim())
      setCreateOpen(false)
      setName('')
      await load()
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create workspace.')
    } finally {
      setCreating(false)
    }
  }

  async function act(id: string, action: 'start' | 'stop') {
    setPendingAction(`${action}:${id}`)
    setError(null)
    try {
      if (action === 'start') await platformApi.startWorkspace(id)
      else await platformApi.stopWorkspace(id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${action} workspace.`)
    } finally {
      setPendingAction(null)
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    setPendingAction(`delete:${deleteTarget.id}`)
    try {
      await platformApi.deleteWorkspace(deleteTarget.id, true)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete workspace.')
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Workspaces</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Isolated, secure environments where your agents run
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <PlusIcon />
          Create workspace
        </Button>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card data-reveal>
        <CardContent>
          {workspaces === null ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : workspaces.length === 0 ? (
            <EmptyCta
              size="card"
              icon={CubeIcon}
              title="No workspaces yet"
              body="Create your first workspace to run AI agents in a secure, isolated environment."
              action={
                <Button onClick={() => setCreateOpen(true)}>
                  <PlusIcon />
                  Create workspace
                </Button>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Agents</TableHead>
                  <TableHead className="text-right">Active runs</TableHead>
                  <TableHead>Last active</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {workspaces.map((ws) => (
                  <TableRow key={ws.id}>
                    <TableCell>
                      <Link
                        href={`/dashboard/workspaces/${ws.id}`}
                        className="font-medium hover:underline"
                      >
                        {ws.name}
                      </Link>
                      {ws.status === 'ERROR' && ws.statusReason && (
                        <p className="text-destructive mt-0.5 max-w-md truncate text-xs">
                          {ws.statusReason}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={ws.status} />
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {ws.agentCount ?? '—'}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {ws.activeRuns ?? '—'}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRelative(ws.lastActiveAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {ws.status === 'STOPPED' && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Start"
                            disabled={pendingAction?.endsWith(ws.id) ?? false}
                            onClick={() => act(ws.id, 'start')}
                          >
                            {pendingAction === `start:${ws.id}` ? (
                              <CircleNotchIcon className="animate-spin" />
                            ) : (
                              <PlayIcon />
                            )}
                          </Button>
                        )}
                        {ws.status === 'RUNNING' && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Stop"
                            disabled={pendingAction?.endsWith(ws.id) ?? false}
                            onClick={() => act(ws.id, 'stop')}
                          >
                            {pendingAction === `stop:${ws.id}` ? (
                              <CircleNotchIcon className="animate-spin" />
                            ) : (
                              <StopIcon />
                            )}
                          </Button>
                        )}
                        <Button variant="ghost" size="icon" aria-label="Open" asChild>
                          <Link href={`/dashboard/workspaces/${ws.id}`}>
                            <ArrowSquareOutIcon />
                          </Link>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Delete"
                          className="text-destructive hover:text-destructive"
                          disabled={pendingAction?.endsWith(ws.id) ?? false}
                          onClick={() => setDeleteTarget(ws)}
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

      {/* Create dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <form onSubmit={handleCreate}>
            <DialogHeader>
              <DialogTitle>Create workspace</DialogTitle>
              <DialogDescription>
                Provisions an isolated workspace with the three agent templates
                (Developer, QA, Marketing) ready to run.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-4">
              {createError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{createError}</AlertDescription>
                </Alert>
              )}
              <Label htmlFor="ws-name">Name</Label>
              <Input
                id="ws-name"
                placeholder="e.g. my-project"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                minLength={2}
                maxLength={50}
                autoFocus
              />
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
                Create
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
              This permanently deletes the workspace and everything in it. This cannot
              be undone.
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
