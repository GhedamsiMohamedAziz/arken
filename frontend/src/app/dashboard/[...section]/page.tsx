'use client'

import { usePathname } from 'next/navigation'
import { TrayIcon } from '@phosphor-icons/react'
import { Card, CardContent } from '@/components/ui/card'
import { Reveal } from '@/components/reveal'

export default function DashboardSectionPage() {
  const pathname = usePathname()
  const section = pathname.split('/').pop()?.replace(/-/g, ' ') ?? 'This section'
  const title = section.charAt(0).toUpperCase() + section.slice(1)

  return (
    <Reveal className="space-y-6">
      <h1 data-reveal className="text-2xl font-semibold tracking-tight">
        {title}
      </h1>
      <Card data-reveal>
        <CardContent className="flex min-h-[28rem] flex-col items-center justify-center gap-1 text-center">
          <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
            <TrayIcon className="size-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold">Nothing here yet</h2>
          <p className="text-muted-foreground max-w-xs text-sm">
            The {section} page is empty for now.
          </p>
        </CardContent>
      </Card>
    </Reveal>
  )
}
