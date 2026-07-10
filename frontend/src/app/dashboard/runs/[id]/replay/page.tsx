'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import {
  ArrowLeftIcon,
  ArrowCounterClockwiseIcon,
  GaugeIcon,
  PauseIcon,
  PlayIcon,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import { EventRow } from '@/components/event-timeline'
import { StatusBadge, formatCost, formatTokens } from '@/components/status-badge'
import { phase2Api, type RunEvent, type TraceNode } from '@/lib/platform-api'
import { cn } from '@/lib/utils'

// Playback pacing: real inter-event gaps are honored but clamped into a
// watchable band — bursts still spread out, long idle gaps don't stall the show.
const TICK_MS = 50
const MIN_GAP_MS = 140
const MAX_GAP_MS = 1500
const TAIL_MS = 500
const SPEEDS = [1, 2, 4] as const

/** Every event in the run and its delegated children, in wall-clock order. */
function flattenEvents(node: TraceNode): RunEvent[] {
  const all = [...node.events]
  for (const child of node.children) all.push(...flattenEvents(child))
  return all.sort((a, b) => {
    const t = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    return t !== 0 ? t : a.seq - b.seq
  })
}

export default function RunReplayPage() {
  const runId = useParams<{ id: string }>().id
  const [trace, setTrace] = useState<TraceNode | null>(null)
  const [notFound, setNotFound] = useState(false)

  const [elapsed, setElapsed] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1)
  const elapsedRef = useRef(0)
  const stageRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    phase2Api
      .getRunTrace(runId)
      .then((t) => {
        if (!active) return
        setTrace(t)
        setPlaying(true) // auto-play on load
      })
      .catch(() => {
        if (active) setNotFound(true)
      })
    return () => {
      active = false
    }
  }, [runId])

  // Build the paced schedule: each event gets a cumulative "reveal at" offset.
  const { schedule, total } = useMemo(() => {
    const evs = trace ? flattenEvents(trace) : []
    const sched: { event: RunEvent; at: number }[] = []
    let acc = 0
    for (let i = 0; i < evs.length; i++) {
      if (i > 0) {
        const gap = new Date(evs[i].createdAt).getTime() - new Date(evs[i - 1].createdAt).getTime()
        acc += Math.min(Math.max(gap, MIN_GAP_MS), MAX_GAP_MS)
      }
      sched.push({ event: evs[i], at: acc })
    }
    return { schedule: sched, total: sched.length ? acc + TAIL_MS : 0 }
  }, [trace])

  // Advance the clock while playing. All setState happens inside the interval
  // callback (never synchronously in the effect body).
  useEffect(() => {
    if (!playing || total === 0) return
    const id = setInterval(() => {
      const next = Math.min(elapsedRef.current + TICK_MS * speed, total)
      elapsedRef.current = next
      setElapsed(next)
      if (next >= total) setPlaying(false)
    }, TICK_MS)
    return () => clearInterval(id)
  }, [playing, speed, total])

  const revealed = useMemo(() => schedule.filter((s) => s.at <= elapsed), [schedule, elapsed])

  // Auto-scroll the stage as events reveal (DOM side effect, no setState).
  useEffect(() => {
    stageRef.current?.scrollTo({ top: stageRef.current.scrollHeight, behavior: 'smooth' })
  }, [revealed.length])

  const stats = useMemo(() => {
    let inTok = 0,
      outTok = 0,
      cost = 0
    for (const { event } of revealed) {
      if (event.type === 'LLM_CALL') {
        inTok += Number(event.payload.inputTokens ?? 0)
        outTok += Number(event.payload.outputTokens ?? 0)
        cost += Number(event.payload.costUsd ?? 0)
      }
    }
    return { inTok, outTok, cost }
  }, [revealed])

  const atEnd = total > 0 && elapsed >= total
  const seek = useCallback((ms: number) => {
    const v = Math.max(0, ms)
    elapsedRef.current = v
    setElapsed(v)
  }, [])

  function togglePlay() {
    if (playing) {
      setPlaying(false)
      return
    }
    if (atEnd) seek(0)
    setPlaying(true)
  }
  function restart() {
    seek(0)
    setPlaying(true)
  }
  function cycleSpeed() {
    setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])
  }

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

  const pct = total ? Math.round((elapsed / total) * 100) : 0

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

      {/* Player */}
      <Card data-reveal>
        <CardContent className="space-y-4 pt-6">
          {/* Controls */}
          <div className="flex items-center gap-3">
            <Button size="icon" onClick={togglePlay} disabled={total === 0} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
            </Button>
            <Button size="icon" variant="outline" onClick={restart} disabled={total === 0} aria-label="Restart">
              <ArrowCounterClockwiseIcon />
            </Button>
            <Button variant="outline" size="sm" onClick={cycleSpeed} disabled={total === 0} className="tabular-nums">
              <GaugeIcon />
              {speed}×
            </Button>
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">
              {revealed.length}/{schedule.length} events
            </span>
          </div>

          {/* Scrubber */}
          <div className="space-y-1.5">
            <input
              type="range"
              min={0}
              max={total || 1}
              value={Math.min(elapsed, total || 1)}
              onChange={(e) => {
                setPlaying(false)
                seek(Number(e.target.value))
              }}
              disabled={total === 0}
              aria-label="Seek"
              className="accent-primary h-1.5 w-full cursor-pointer"
            />
            <div className="text-muted-foreground flex justify-between text-[11px] tabular-nums">
              <span>{(elapsed / 1000).toFixed(1)}s</span>
              <span>{pct}%</span>
              <span>{(total / 1000).toFixed(1)}s</span>
            </div>
          </div>

          {/* Live accumulators — tick up as LLM calls reveal */}
          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat label="Tokens in" value={formatTokens(stats.inTok)} />
            <Stat label="Tokens out" value={formatTokens(stats.outTok)} />
            <Stat label="Cost" value={formatCost(stats.cost)} />
          </div>
        </CardContent>
      </Card>

      {/* Stage */}
      <div
        ref={stageRef}
        data-reveal
        className="bg-muted/30 max-h-[26rem] space-y-0.5 overflow-y-auto rounded-xl border p-3"
      >
        {trace === null ? (
          <div className="space-y-2 py-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-6 rounded-lg" />
            ))}
          </div>
        ) : schedule.length === 0 ? (
          <p className="text-muted-foreground py-10 text-center text-sm">No events to replay for this run.</p>
        ) : (
          revealed.map(({ event }, i) => (
            <div
              key={`${event.seq}-${i}`}
              className={cn(
                'transition-colors',
                i === revealed.length - 1 && !atEnd && 'bg-primary/5 rounded-lg',
              )}
            >
              <EventRow event={event} />
            </div>
          ))
        )}
      </div>
    </Reveal>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-muted/40 rounded-lg py-2">
      <p className="text-sm font-semibold tabular-nums">{value}</p>
      <p className="text-muted-foreground text-[11px]">{label}</p>
    </div>
  )
}
