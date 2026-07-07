'use client'

import { MagnifyingGlassIcon } from '@phosphor-icons/react'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { ThemeToggle } from '@/components/theme-toggle'
import { Notifications } from '@/components/notifications'

export function SiteHeader() {
  return (
    <header className="bg-background/80 sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 rounded-t-xl border-b px-4 backdrop-blur-sm">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-1 !h-4" />

      <div className="relative hidden w-full max-w-sm md:block">
        <MagnifyingGlassIcon className="text-muted-foreground absolute top-1/2 left-3.5 size-4 -translate-y-1/2" />
        <Input placeholder="Search…" className="bg-muted/50 h-9 border-none pl-10" />
        <kbd className="bg-background text-muted-foreground pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium">
          ⌘K
        </kbd>
      </div>

      <div className="ml-auto flex items-center gap-1">
        <Notifications />
        <ThemeToggle />
      </div>
    </header>
  )
}
