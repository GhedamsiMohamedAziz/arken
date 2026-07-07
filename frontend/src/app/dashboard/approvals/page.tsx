'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  CheckIcon,
  CircleNotchIcon,
  ClockIcon,
  HourglassIcon,
  SealCheckIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Reveal } from '@/components/reveal'
import { approvalsApi, type Approval, type ApprovalStatus } from '@/lib/platform-api'

function formatExpires(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return 'expired'
  const hours = Math.floor(ms / 3_600_000)
  if (hours < 1) return `in ${Math.max(1, Math.floor(ms / 60_000))}min`
  return `in ${hours}h`
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function StatusBadge({ status }: { status: ApprovalStatus }) {
  switch (status) {
    case 'PENDING':
      return (
        <Badge variant="secondary">
          <HourglassIcon />
          Pending
        </Badge>
      )
    case 'APPROVED':
      return (
        <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
          <CheckIcon />
          Approved
        </Badge>
      )
    case 'REJECTED':
      return (
        <Badge className="bg-destructive/15 text-destructive">
          <XIcon />
          Rejected
        </Badge>
      )
    case 'EXPIRED':
      return (
        <Badge variant="outline">
          <ClockIcon />
          Expired
        </Badge>
      )
  }
}

export default function ApprovalsPage() {
  const [approvals, setApprovals] = useState<Approval[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await approvalsApi.list({ limit: 100 })
      setApprovals(res.approvals)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load approvals.')
    }
  }, [])

  useEffect(() => {
    const kickoff = setTimeout(() => void load(), 0)
    const timer = setInterval(() => void load(), 30_000)
    return () => {
      clearTimeout(kickoff)
      clearInterval(timer)
    }
  }, [load])

  async function decideOn(id: string, decision: 'approve' | 'reject') {
    setPending(`${decision}:${id}`)
    setError(null)
    try {
      if (decision === 'approve') await approvalsApi.approve(id)
      else await approvalsApi.reject(id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${decision} this request.`)
    } finally {
      setPending(null)
    }
  }

  const pendingApprovals = (approvals ?? []).filter((a) => a.status === 'PENDING')
  const history = (approvals ?? []).filter((a) => a.status !== 'PENDING')

  return (
    <Reveal className="space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Approvals</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Workflow steps paused and waiting for a human decision
        </p>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Pending requests as cards */}
      <div data-reveal className="space-y-4">
        {approvals === null ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-36 w-full" />
            ))}
          </div>
        ) : pendingApprovals.length === 0 ? (
          <Card>
            <CardContent className="text-muted-foreground flex flex-col items-center gap-2 py-10 text-sm">
              <SealCheckIcon className="size-8 opacity-50" />
              Nothing to approve right now.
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
                      Requested {formatDate(a.createdAt)} · expires {formatExpires(a.expiresAt)}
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
                      {a.context.agentType ? ` (${a.context.agentType})` : ''}
                    </span>
                  )}
                  {a.executionId && (
                    <Link
                      href={`/dashboard/workflows?execution=${a.executionId}`}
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
                    disabled={pending !== null}
                    onClick={() => decideOn(a.id, 'reject')}
                  >
                    {pending === `reject:${a.id}` ? (
                      <CircleNotchIcon className="animate-spin" />
                    ) : (
                      <XIcon />
                    )}
                    Reject
                  </Button>
                  <Button disabled={pending !== null} onClick={() => decideOn(a.id, 'approve')}>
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
          {approvals === null ? (
            <Skeleton className="h-12 w-full" />
          ) : history.length === 0 ? (
            <p className="text-muted-foreground py-4 text-center text-sm">No decisions yet.</p>
          ) : (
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
                    <TableCell className="max-w-105 truncate font-medium">{a.title}</TableCell>
                    <TableCell>
                      <StatusBadge status={a.status} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {a.decidedByName ?? (a.status === 'EXPIRED' ? 'System (expiry)' : '—')}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {a.decidedAt ? formatDate(a.decidedAt) : '—'}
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
