'use client'

import { useCallback, useEffect, useState } from 'react'
import { BellIcon, ChecksIcon } from '@phosphor-icons/react'
import { api, type Notification } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

function timeAgo(iso: string): string {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export function Notifications() {
  const [items, setItems] = useState<Notification[]>([])
  const [unread, setUnread] = useState(0)

  const load = useCallback(async () => {
    try {
      const res = await api.notifications()
      setItems(res.notifications)
      setUnread(res.unread)
    } catch {
      // Ignore — the bell just won't show a badge if the fetch fails.
    }
  }, [])

  useEffect(() => {
    let active = true
    api
      .notifications()
      .then((res) => {
        if (!active) return
        setItems(res.notifications)
        setUnread(res.unread)
      })
      .catch(() => {
        // Ignore — the bell just won't show a badge if the fetch fails.
      })
    // Poll so notifications from background events (workflows, triggers, MCP)
    // surface without a manual refresh.
    const timer = setInterval(load, 30_000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [load])

  async function markAllRead() {
    await api.markNotificationsRead()
    setItems((prev) => prev.map((n) => ({ ...n, read: true })))
    setUnread(0)
  }

  return (
    <DropdownMenu onOpenChange={(open) => open && load()}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={unread > 0 ? `Notifications (${unread} unread)` : 'Notifications'}
          className="relative"
        >
          <BellIcon />
          {unread > 0 && (
            <span className="bg-destructive border-background absolute top-1.5 right-1.5 size-2 rounded-full border-2" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-0">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <span className="text-sm font-semibold">Notifications</span>
          {unread > 0 && (
            <Button variant="ghost" size="xs" onClick={markAllRead}>
              <ChecksIcon />
              Mark all read
            </Button>
          )}
        </div>

        {items.length === 0 ? (
          <div className="text-muted-foreground px-4 py-10 text-center text-sm">
            You&apos;re all caught up.
          </div>
        ) : (
          <ul className="max-h-80 overflow-y-auto py-1">
            {items.map((n) => (
              <li
                key={n.id}
                className={cn(
                  'flex gap-3 px-4 py-3 text-sm transition-colors',
                  !n.read && 'bg-primary/5',
                )}
              >
                <span
                  className={cn(
                    'mt-1.5 size-2 shrink-0 rounded-full',
                    n.read ? 'bg-transparent' : 'bg-primary',
                  )}
                />
                <div className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn('truncate', !n.read && 'font-medium')}>
                      {n.title}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-xs">
                      {timeAgo(n.createdAt)}
                    </span>
                  </div>
                  <p className="text-muted-foreground mt-0.5 line-clamp-2 text-xs leading-relaxed">
                    {n.body}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
