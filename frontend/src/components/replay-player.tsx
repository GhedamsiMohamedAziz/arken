'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowCounterClockwiseIcon,
  GaugeIcon,
  PauseIcon,
  PlayIcon,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { EventRow } from '@/components/event-timeline'
import { formatCost, formatTokens } from '@/components/status-badge'
import type { RunEvent } from '@/lib/platform-api'
import { cn } from '@/lib/utils'

// Real inter-event gaps are honored but clamped into a watchable band — bursts
// spread out, long idle gaps don't stall the show.
const TICK_MS = 50
const MIN_GAP_MS = 140
const MAX_GAP_MS = 1500
const TAIL_MS = 500
const SPEEDS = [1, 2, 4] as const

/**
 * Self-contained playback engine for a run's events — shared by the in-app
 * replay page and the public shared-link page. Purely a function of the events
 * it's given; no data fetching.
 */
export function ReplayPlayer({ events, autoPlay = true }: { events: RunEvent[]; autoPlay?: boolean }) {
  const [elapsed, setElapsed] = useState(0)
  const [playing, setPlaying] = useState(autoPlay)
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1)
  const elapsedRef = useRef(0)
  const stageRef = useRef<HTMLDivElement>(null)

  const { schedule, total } = useMemo(() => {
    // Tolerate unparseable timestamps: a NaN would poison `acc`/`total` and stop
    // the whole player. Fall back to 0 so pacing degrades to the min gap.
    const ms = (iso: string) => {
      const t = Date.parse(iso)
      return Number.isFinite(t) ? t : 0
    }
    const evs = [...events].sort((a, b) => {
      const t = ms(a.createdAt) - ms(b.createdAt)
      return t !== 0 ? t : a.seq - b.seq
    })
    const sched: { event: RunEvent; at: number }[] = []
    let acc = 0
    for (let i = 0; i < evs.length; i++) {
      if (i > 0) {
        const gap = ms(evs[i].createdAt) - ms(evs[i - 1].createdAt)
        acc += Math.min(Math.max(gap, MIN_GAP_MS), MAX_GAP_MS)
      }
      sched.push({ event: evs[i], at: acc })
    }
    return { schedule: sched, total: sched.length ? acc + TAIL_MS : 0 }
  }, [events])

  // Advance the clock while playing — all setState inside the interval callback.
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

  const pct = total ? Math.round((elapsed / total) * 100) : 0

  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="space-y-4 pt-6">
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

          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat label="Tokens in" value={formatTokens(stats.inTok)} />
            <Stat label="Tokens out" value={formatTokens(stats.outTok)} />
            <Stat label="Cost" value={formatCost(stats.cost)} />
          </div>
        </CardContent>
      </Card>

      <div
        ref={stageRef}
        className="bg-muted/30 max-h-[26rem] space-y-0.5 overflow-y-auto rounded-xl border p-3"
      >
        {schedule.length === 0 ? (
          <p className="text-muted-foreground py-10 text-center text-sm">No events to replay for this run.</p>
        ) : (
          revealed.map(({ event }, i) => (
            <div
              key={`${event.seq}-${i}`}
              className={cn('transition-colors', i === revealed.length - 1 && !atEnd && 'bg-primary/5 rounded-lg')}
            >
              <EventRow event={event} />
            </div>
          ))
        )}
      </div>
    </div>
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
