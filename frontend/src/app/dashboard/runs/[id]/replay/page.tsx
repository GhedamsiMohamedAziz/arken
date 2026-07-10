'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import {
  ArrowLeftIcon,
  CheckIcon,
  CircleNotchIcon,
  CopyIcon,
  LinkSimpleIcon,
  TrashIcon,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import { ReplayPlayer } from '@/components/replay-player'
import { StatusBadge } from '@/components/status-badge'
import { phase2Api, type RunEvent, type TraceNode } from '@/lib/platform-api'

/** All events in the run and its delegated children (order handled by the player). */
function flattenEvents(node: TraceNode): RunEvent[] {
  const all = [...node.events]
  for (const child of node.children) all.push(...flattenEvents(child))
  return all
}

export default function RunReplayPage() {
  const runId = useParams<{ id: string }>().id
  const [trace, setTrace] = useState<TraceNode | null>(null)
  const [notFound, setNotFound] = useState(false)

  useEffect(() => {
    let active = true
    phase2Api
      .getRunTrace(runId)
      .then((t) => active && setTrace(t))
      .catch(() => active && setNotFound(true))
    return () => {
      active = false
    }
  }, [runId])

  if (notFound) {
    return (
      <div className="text-muted-foreground py-16 text-center text-sm">
        Run not found.{' '}
        <Link href="/dashboard/runs" className="text-primary underline">
          Back to Runs
        </Link>
      </div>
    )
  }

  return (
    <Reveal className="mx-auto w-full max-w-3xl space-y-6">
      <div data-reveal>
        <Link
          href={`/dashboard/runs/${runId}`}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeftIcon className="size-4" />
          Back to run
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {trace ? (
            <>
              <h1 className="text-2xl font-semibold tracking-tight">{trace.run.agentName}</h1>
              <StatusBadge status={trace.run.status} />
              <span className="text-muted-foreground text-sm">Replay</span>
            </>
          ) : (
            <Skeleton className="h-8 w-56" />
          )}
        </div>
      </div>

      <div data-reveal>
        <ShareControl runId={runId} />
      </div>

      <div data-reveal>
        {trace ? (
          <ReplayPlayer events={flattenEvents(trace)} />
        ) : (
          <div className="space-y-2">
            <Skeleton className="h-40 rounded-xl" />
            <Skeleton className="h-40 rounded-xl" />
          </div>
        )}
      </div>
    </Reveal>
  )
}

/** Mint / copy / revoke a public, auth-free replay link for this run. */
function ShareControl({ runId }: { runId: string }) {
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let active = true
    phase2Api
      .getRunShareToken(runId)
      .then((r) => active && setToken(r.token ?? null))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [runId])

  const url = token && typeof window !== 'undefined' ? `${window.location.origin}/replay/${token}` : ''

  async function create() {
    setBusy(true)
    try {
      const { token } = await phase2Api.mintRunShare(runId)
      setToken(token)
    } finally {
      setBusy(false)
    }
  }
  async function revoke() {
    setBusy(true)
    try {
      await phase2Api.revokeRunShare(runId)
      setToken(null)
      setCopied(false)
    } finally {
      setBusy(false)
    }
  }
  async function copy() {
    if (!url) return
    await navigator.clipboard.writeText(url)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <>
      {copied && (
        <div
          role="status"
          className="bg-foreground text-background fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-2 text-sm shadow-lg"
        >
          Link copied to clipboard
        </div>
      )}
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 py-4">
          <LinkSimpleIcon className="text-muted-foreground size-4 shrink-0" />
        {token ? (
          <>
            <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-9 min-w-0 flex-1 font-mono text-xs" />
            <Button variant="outline" size="sm" onClick={copy}>
              {copied ? <CheckIcon className="text-emerald-600" /> : <CopyIcon />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button variant="outline" size="sm" onClick={revoke} disabled={busy}>
              {busy ? <CircleNotchIcon className="animate-spin" /> : <TrashIcon />}
              Revoke
            </Button>
          </>
        ) : (
          <>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">Share a public replay</p>
              <p className="text-muted-foreground text-xs">
                Anyone with the link can watch this run — no account needed. Costs and internals are hidden.
              </p>
            </div>
            <Button size="sm" onClick={create} disabled={busy}>
              {busy ? <CircleNotchIcon className="animate-spin" /> : <LinkSimpleIcon />}
              Create link
            </Button>
          </>
        )}
        </CardContent>
      </Card>
    </>
  )
}
