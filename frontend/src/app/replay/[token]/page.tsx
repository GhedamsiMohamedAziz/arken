'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { LightningIcon } from '@phosphor-icons/react'
import { Skeleton } from '@/components/ui/skeleton'
import { ReplayPlayer } from '@/components/replay-player'
import { StatusBadge } from '@/components/status-badge'
import { phase2Api, type PublicReplay, type RunEvent } from '@/lib/platform-api'

function flattenEvents(node: PublicReplay): RunEvent[] {
  const all = [...node.events]
  for (const child of node.children) all.push(...flattenEvents(child))
  return all
}

export default function PublicReplayPage() {
  const token = useParams<{ token: string }>().token
  const [replay, setReplay] = useState<PublicReplay | null>(null)
  const [gone, setGone] = useState(false)

  useEffect(() => {
    let active = true
    phase2Api
      .getPublicReplay(token)
      .then((r) => active && setReplay(r.replay))
      .catch(() => active && setGone(true))
    return () => {
      active = false
    }
  }, [token])

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-6 px-4 py-10">
      {/* Brand bar */}
      <div className="flex items-center gap-2">
        <span className="bg-primary/10 text-primary flex size-7 items-center justify-center rounded-lg">
          <LightningIcon weight="fill" className="size-4" />
        </span>
        <span className="font-semibold tracking-tight">Arken</span>
        <span className="text-muted-foreground text-sm">· run replay</span>
      </div>

      {gone ? (
        <div className="text-muted-foreground rounded-xl border border-dashed py-16 text-center text-sm">
          This replay link is no longer available.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            {replay ? (
              <>
                <h1 className="text-2xl font-semibold tracking-tight">{replay.run.agentName}</h1>
                <StatusBadge status={replay.run.status} />
              </>
            ) : (
              <Skeleton className="h-8 w-56" />
            )}
          </div>

          {replay ? (
            <ReplayPlayer events={flattenEvents(replay)} />
          ) : (
            <div className="space-y-2">
              <Skeleton className="h-40 rounded-xl" />
              <Skeleton className="h-40 rounded-xl" />
            </div>
          )}
        </>
      )}

      <p className="text-muted-foreground mt-auto pt-6 text-center text-xs">
        Recorded on{' '}
        <a href="https://arken.dev" className="hover:text-foreground underline">
          Arken
        </a>{' '}
        — watch AI agents work.
      </p>
    </div>
  )
}
