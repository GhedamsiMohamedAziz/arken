'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  ArrowClockwiseIcon,
  CheckIcon,
  CircleNotchIcon,
  ClockIcon,
  SealCheckIcon,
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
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
import { approvalsApi, type Approval } from '@/lib/platform-api'

const AGENT_TYPE_LABELS: Record<string, string> = {
  PLANNER: 'Planner',
  DEVELOPER: 'Developer',
  QA: 'QA',
  REVIEWER: 'Reviewer',
  MARKETING: 'Marketing',
  CUSTOM: 'Custom',
}

/** "expires in 3h" while live, "expired" once past the deadline. */
function expiryLabel(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return 'expired'
  const hours = Math.floor(ms / 3_600_000)
  if (hours < 1) return `expires in ${Math.max(1, Math.floor(ms / 60_000))}min`
  return `expires in ${hours}h`
}

const HISTORY_PAGE_SIZE = 25

export default function ApprovalsPage() {
  // Pending is a small, unpaginated set refreshed by the 30s poll. History is
  // paginated by cursor and only reloaded on explicit actions (refresh, a
  // decision, or Load more) — the poll never resets an expanded history pager.
  const [pendingApprovals, setPendingApprovals] = useState<Approval[] | null>(null)
  const [history, setHistory] = useState<Approval[]>([])
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [historyCursor, setHistoryCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [rejectTarget, setRejectTarget] = useState<Approval | null>(null)
  const [rejectReason, setRejectReason] = useState('')

  const loadPending = useCallback(async () => {
    try {
      const res = await approvalsApi.list({ status: 'PENDING', limit: 100 })
      setPendingApprovals(res.approvals)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load approvals.')
    }
  }, [])

  // Decided approvals. The list endpoint filters by a single status, so we page
  // the full list and drop any still-PENDING rows client-side (they cluster at
  // the top by createdAt and show as cards above). Passing a cursor appends the
  // next page; passing none resets to the first page.
  const loadHistory = useCallback(async (cursor?: string) => {
    try {
      const res = await approvalsApi.list({ limit: HISTORY_PAGE_SIZE, cursor })
      const decided = res.approvals.filter((a) => a.status !== 'PENDING')
      setHistory((prev) => (cursor ? [...prev, ...decided] : decided))
      setHistoryCursor(res.nextCursor ?? null)
      setHistoryLoaded(true)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load approvals.')
    }
  }, [])

  useEffect(() => {
    const kickoff = setTimeout(() => {
      void loadPending()
      void loadHistory()
    }, 0)
    // Poll refreshes the pending set only — the history pager is preserved.
    const timer = setInterval(() => void loadPending(), 30_000)
    return () => {
      clearTimeout(kickoff)
      clearInterval(timer)
    }
  }, [loadPending, loadHistory])

  async function refresh() {
    setRefreshing(true)
    // Explicit refresh reloads both, resetting history to the first page.
    await Promise.all([loadPending(), loadHistory()])
    setRefreshing(false)
  }

  async function decideOn(id: string, decision: 'approve' | 'reject', reason?: string) {
    setPending(`${decision}:${id}`)
    setError(null)
    try {
      if (decision === 'approve') await approvalsApi.approve(id)
      else await approvalsApi.reject(id, reason)
      // The item leaves pending and joins history — refresh both. History resets
      // to the first page so the fresh decision is visible at the top.
      await Promise.all([loadPending(), loadHistory()])
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${decision} this request.`)
    } finally {
      setPending(null)
    }
  }

  function openReject(a: Approval) {
    setRejectReason('')
    setRejectTarget(a)
  }

  async function confirmReject() {
    if (!rejectTarget) return
    const { id } = rejectTarget
    const reason = rejectReason
    setRejectTarget(null)
    await decideOn(id, 'reject', reason)
  }

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Approvals</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Workflow steps paused and waiting for a human decision
          </p>
        </div>
        <Button
          variant="outline"
          size="icon"
          aria-label="Refresh"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          {refreshing ? <CircleNotchIcon className="animate-spin" /> : <ArrowClockwiseIcon />}
        </Button>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Pending requests as cards */}
      <div data-reveal className="space-y-4">
        {pendingApprovals === null ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-36 w-full" />
            ))}
          </div>
        ) : pendingApprovals.length === 0 ? (
          <Card>
            <CardContent>
              <EmptyCta
                icon={SealCheckIcon}
                title="All caught up"
                body="Nothing needs your decision right now. Workflow steps that pause for approval will appear here."
              />
            </CardContent>
          </Card>
        ) : (
          pendingApprovals.map((a) => (
            <Card key={a.id}>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-base">{a.title}</CardTitle>
                    <CardDescription className="mt-1">
                      Requested {formatRelative(a.createdAt)} · {expiryLabel(a.expiresAt)}
                    </CardDescription>
                  </div>
                  <StatusBadge status={a.status} />
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                  {a.context.workflowName && (
                    <span>
                      <span className="text-muted-foreground">Workflow:</span>{' '}
                      {a.context.workflowName}
                    </span>
                  )}
                  {a.stepOrder !== null && (
                    <span>
                      <span className="text-muted-foreground">Step:</span> {a.stepOrder}
                      {a.context.agentType
                        ? ` (${AGENT_TYPE_LABELS[a.context.agentType] ?? a.context.agentType})`
                        : ''}
                    </span>
                  )}
                  {a.executionId && (
                    <Link
                      href={`/dashboard/workflows/executions/${a.executionId}`}
                      className="text-primary underline-offset-4 hover:underline"
                    >
                      View execution
                    </Link>
                  )}
                </div>
                {typeof a.context.inputPreview === 'string' && a.context.inputPreview && (
                  <pre className="bg-muted/50 text-muted-foreground max-h-40 overflow-auto rounded-md p-3 font-mono text-xs whitespace-pre-wrap">
                    {a.context.inputPreview}
                  </pre>
                )}
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    disabled={pending?.endsWith(a.id) ?? false}
                    onClick={() => openReject(a)}
                  >
                    {pending === `reject:${a.id}` ? (
                      <CircleNotchIcon className="animate-spin" />
                    ) : (
                      <XIcon />
                    )}
                    Reject
                  </Button>
                  <Button
                    disabled={pending?.endsWith(a.id) ?? false}
                    onClick={() => decideOn(a.id, 'approve')}
                  >
                    {pending === `approve:${a.id}` ? (
                      <CircleNotchIcon className="animate-spin" />
                    ) : (
                      <CheckIcon />
                    )}
                    Approve
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {/* History */}
      <Card data-reveal>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ClockIcon className="text-muted-foreground" />
            History
          </CardTitle>
          <CardDescription>Past decisions on this organization&apos;s approvals</CardDescription>
        </CardHeader>
        <CardContent>
          {!historyLoaded ? (
            <Skeleton className="h-12 w-full" />
          ) : history.length === 0 && !historyCursor ? (
            <p className="text-muted-foreground py-4 text-center text-sm">No decisions yet.</p>
          ) : (
            <>
              {history.length > 0 && (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Request</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Decided by</TableHead>
                      <TableHead>Decided at</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {history.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="max-w-105 align-top font-medium">
                          <span className="block truncate">{a.title}</span>
                          {a.decisionReason && (
                            <span className="text-muted-foreground mt-1 block text-xs font-normal">
                              Reason: {a.decisionReason}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={a.status} />
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {a.decidedByName ?? (a.status === 'EXPIRED' ? 'System (expiry)' : '—')}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {a.decidedAt ? formatRelative(a.decidedAt) : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {historyCursor && (
                <div className="mt-4 flex justify-center">
                  <Button
                    variant="outline"
                    disabled={loadingMore}
                    onClick={async () => {
                      setLoadingMore(true)
                      await loadHistory(historyCursor)
                      setLoadingMore(false)
                    }}
                  >
                    {loadingMore && <CircleNotchIcon className="animate-spin" />}
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <AlertDialog
        open={rejectTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRejectTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject this request?</AlertDialogTitle>
            <AlertDialogDescription>
              The workflow step will fail and its execution will stop. You can add a reason so the
              operator understands why.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reject-reason">Reason (optional)</Label>
            <Textarea
              id="reject-reason"
              value={rejectReason}
              maxLength={1000}
              placeholder="Add a short note for the operator"
              onChange={(e) => setRejectReason(e.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void confirmReject()}>
              Reject request
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Reveal>
  )
}
