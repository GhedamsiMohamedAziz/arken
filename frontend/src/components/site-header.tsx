'use client'

import { Suspense } from 'react'
import { MagnifyingGlassIcon } from '@phosphor-icons/react'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { ThemeToggle } from '@/components/theme-toggle'
import { Notifications } from '@/components/notifications'
import { WorkspaceSwitcher } from '@/components/workspace-switcher'
import { openCommandPalette } from '@/components/command-palette'
import { useClientValue } from '@/hooks/use-client-value'

export function SiteHeader() {
  // Show Ctrl on non-Apple platforms; ⌘ on macOS. Read on the client (⌘ on SSR).
  const modKey = useClientValue(
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl '),
    '⌘',
  )

  return (
    <header className="bg-background/80 sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 rounded-t-xl border-b px-4 backdrop-blur-sm">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-1 !h-4" />

      {/* Global workspace context — drives every workspace-scoped page. */}
      <Suspense fallback={null}>
        <WorkspaceSwitcher />
      </Suspense>

      {/* Opens the ⌘K command palette. */}
      <button
        type="button"
        onClick={openCommandPalette}
        className="bg-muted/50 text-muted-foreground hover:bg-muted hidden h-9 w-full max-w-sm items-center gap-2 rounded-md px-3.5 text-sm transition-colors md:flex"
      >
        <MagnifyingGlassIcon className="size-4 shrink-0" />
        <span>Search or jump to…</span>
        <kbd className="bg-background text-muted-foreground ml-auto rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium">
          {modKey}K
        </kbd>
      </button>

      {/* Compact trigger on mobile (no room for the full search bar). */}
      <button
        type="button"
        aria-label="Search"
        onClick={openCommandPalette}
        className="text-muted-foreground hover:bg-muted ml-auto flex size-9 items-center justify-center rounded-md md:hidden"
      >
        <MagnifyingGlassIcon className="size-4" />
      </button>

      <div className="flex items-center gap-1 md:ml-auto">
        <Notifications />
        <ThemeToggle />
      </div>
    </header>
  )
}
