'use client'

import type { ComponentType, ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * Shared empty-state block: icon tile + heading + helper text + optional CTA.
 *
 * - `size="panel"` — compact variant for dashboard panels (size-11 tile,
 *   text-sm heading, fills its flex parent).
 * - `size="card"`  — full-card variant for page-level empty states inside a
 *   Card (size-12 tile, text-lg heading, min-h-72 by default — override the
 *   height via `className`, e.g. `min-h-64`).
 *
 * Pass ready-made Button(s)/links as `action` WITHOUT margin classes — the
 * component already applies the house spacing (mt-2 for panel, mt-4 for card).
 */
export function EmptyCta({
  icon: Icon,
  title,
  body,
  size = 'panel',
  action,
  className,
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  body: string
  size?: 'panel' | 'card'
  action?: ReactNode
  className?: string
}) {
  if (size === 'card') {
    return (
      <div
        className={cn(
          'flex min-h-72 flex-col items-center justify-center gap-1 text-center',
          className,
        )}
      >
        <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
          <Icon className="size-6" />
        </div>
        <h2 className="mt-4 text-lg font-semibold">{title}</h2>
        <p className="text-muted-foreground max-w-xs text-sm">{body}</p>
        {action && (
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>
        )}
      </div>
    )
  }

  return (
    <div
      className={cn(
        'flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center',
        className,
      )}
    >
      <div className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-2xl">
        <Icon className="size-5" />
      </div>
      <h3 className="mt-1 text-sm font-semibold">{title}</h3>
      <p className="text-muted-foreground max-w-xs text-xs">{body}</p>
      {action && (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{action}</div>
      )}
    </div>
  )
}
