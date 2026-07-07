'use client'

import Link from 'next/link'
import { PlusIcon } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Reveal } from '@/components/reveal'
import { useAuth } from '@/lib/auth'

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

export default function DashboardPage() {
  const { user } = useAuth()
  const today = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date())

  return (
    <Reveal className="space-y-6">
      <div data-reveal>
        <p className="text-muted-foreground text-sm">{today}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          {greeting()}, {user?.name?.split(' ')[0]}
        </h1>
      </div>

      <Card data-reveal>
        <CardContent className="flex min-h-[28rem] flex-col items-center justify-center gap-1 text-center">
          <svg width="160" height="120" viewBox="0 0 160 120" aria-hidden="true">
            <rect
              x="34" y="18" width="92" height="60" rx="8"
              className="fill-muted"
              transform="rotate(-6 80 48)"
            />
            <rect
              x="34" y="30" width="92" height="60" rx="8"
              className="fill-primary/15"
              transform="rotate(4 80 60)"
            />
            <rect
              x="30" y="42" width="100" height="64" rx="10"
              className="fill-card stroke-border"
            />
            <rect x="42" y="56" width="40" height="8" rx="4" className="fill-muted-foreground/30" />
            <rect x="42" y="72" width="64" height="8" rx="4" className="fill-muted-foreground/20" />
            <circle cx="120" cy="98" r="16" className="fill-primary" />
            <path
              d="M120 91v14M113 98h14"
              stroke="white"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </svg>
          <h2 className="mt-4 text-lg font-semibold">Nothing here yet</h2>
          <p className="text-muted-foreground max-w-xs text-sm">
            Créez un workspace pour lancer vos premiers agents — leurs runs,
            coûts et automations apparaîtront ici.
          </p>
          <Button className="mt-4" asChild>
            <Link href="/dashboard/workspaces">
              <PlusIcon />
              Créer un workspace
            </Link>
          </Button>
        </CardContent>
      </Card>
    </Reveal>
  )
}
