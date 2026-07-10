'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { useRouter } from 'next/navigation'
import {
  BroadcastIcon,
  CoinsIcon,
  CpuIcon,
  CubeIcon,
  FlowArrowIcon,
  GaugeIcon,
  GearIcon,
  HouseIcon,
  type IconProps,
  LightningIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  PlugsConnectedIcon,
  QuestionIcon,
  RobotIcon,
  SealCheckIcon,
  SignOutIcon,
  StorefrontIcon,
  SunIcon,
  UserIcon,
  UsersIcon,
  WebhooksLogoIcon,
} from '@phosphor-icons/react'
import { useTheme } from 'next-themes'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useAuth } from '@/lib/auth'
import { platformApi, type SearchResult } from '@/lib/platform-api'
import { cn } from '@/lib/utils'

type Icon = ComponentType<IconProps>

interface Command {
  id: string
  label: string
  group: string
  icon: Icon
  keywords?: string
  run: () => void
}

/** Fires the palette from anywhere (e.g. the top-bar search button). */
export function openCommandPalette() {
  window.dispatchEvent(new Event('open-command-palette'))
}

export function CommandPalette() {
  const router = useRouter()
  const { logout, user } = useAuth()
  const { setTheme, resolvedTheme } = useTheme()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const listRef = useRef<HTMLDivElement>(null)

  // Reset query + selection when the palette opens, and reset the active row as
  // the query changes. Adjusted during render (keyed on the previous value) so
  // there's no setState-in-effect / cascading render.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setQuery('')
      setActive(0)
    }
  }
  const [activeForQuery, setActiveForQuery] = useState(query)
  if (query !== activeForQuery) {
    setActiveForQuery(query)
    setActive(0)
  }

  // Debounced cross-entity search (workspaces / agents / workflows / flows).
  // Results are cleared at render (see searchCommands) when the query is too
  // short, so the effect only needs to skip fetching here.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) return
    let cancelled = false
    const timer = setTimeout(() => {
      platformApi
        .search(q)
        .then(({ results }) => {
          if (!cancelled) setSearchResults(results)
        })
        .catch(() => {
          if (!cancelled) setSearchResults([])
        })
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    const onOpen = () => setOpen(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('open-command-palette', onOpen)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('open-command-palette', onOpen)
    }
  }, [])

  const commands: Command[] = useMemo(() => {
    const go = (href: string) => () => {
      setOpen(false)
      router.push(href)
    }
    const nav: Array<[string, string, Icon, string?]> = [
      ['Overview', '/dashboard', HouseIcon],
      ['Cockpit', '/dashboard/cockpit', GaugeIcon],
      ['Gather', '/dashboard/gather', BroadcastIcon, 'office live'],
      ['Workspaces', '/dashboard/workspaces', CubeIcon],
      ['Agents', '/dashboard/agents', RobotIcon],
      ['Workflows', '/dashboard/workflows', FlowArrowIcon],
      ['Automations', '/dashboard/automations', WebhooksLogoIcon, 'webhooks schedules cron triggers'],
      ['Marketplace', '/dashboard/marketplace', StorefrontIcon, 'templates flows'],
      ['Flows', '/dashboard/flows', FlowArrowIcon, 'installed'],
      ['Runs', '/dashboard/runs', ListChecksIcon],
      ['Approvals', '/dashboard/approvals', SealCheckIcon],
      ['Integrations', '/dashboard/integrations', PlugsConnectedIcon, 'mcp connectors'],
      ['Billing & Usage', '/dashboard/costs', CoinsIcon, 'cost spend'],
      ['Team', '/dashboard/team', UsersIcon, 'members invite'],
      ['Settings', '/dashboard/settings', GearIcon],
      ['Help & support', '/dashboard/help', QuestionIcon],
    ]
    const list: Command[] = nav.map(([label, href, icon, keywords]) => ({
      id: `nav:${href}`,
      label,
      group: 'Go to',
      icon,
      keywords,
      run: go(href),
    }))

    if (user?.isPlatformAdmin) {
      list.push(
        { id: 'nav:admin-triggers', label: 'Admin · Trigger runs', group: 'Go to', icon: LightningIcon, run: go('/dashboard/admin/triggers') },
        { id: 'nav:admin-models', label: 'Admin · Models', group: 'Go to', icon: CpuIcon, run: go('/dashboard/admin/models') },
      )
    }

    list.push(
      { id: 'act:new-webhook', label: 'New webhook', group: 'Actions', icon: WebhooksLogoIcon, keywords: 'create hook trigger', run: go('/dashboard/automations') },
      { id: 'act:browse-marketplace', label: 'Browse the Marketplace', group: 'Actions', icon: StorefrontIcon, keywords: 'templates install', run: go('/dashboard/marketplace') },
      { id: 'act:account', label: 'Account settings', group: 'Actions', icon: UserIcon, keywords: 'profile', run: go('/dashboard/settings?tab=profile') },
      {
        id: 'act:theme',
        label: resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        group: 'Actions',
        icon: resolvedTheme === 'dark' ? SunIcon : MoonIcon,
        keywords: 'appearance dark light',
        run: () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'),
      },
      {
        id: 'act:logout',
        label: 'Log out',
        group: 'Actions',
        icon: SignOutIcon,
        run: () => {
          setOpen(false)
          logout()
          router.push('/login')
        },
      },
    )
    return list
  }, [router, logout, user, resolvedTheme, setTheme])

  // Live entity results (workspaces/agents/workflows/flows) → commands.
  const searchCommands = useMemo<Command[]>(() => {
    // Below the 2-char threshold there's no search — clear any stale results.
    if (query.trim().length < 2) return []
    const iconFor = (t: SearchResult['type']): Icon =>
      t === 'workspace' ? CubeIcon : t === 'agent' ? RobotIcon : FlowArrowIcon
    return searchResults.map((r) => ({
      id: `search:${r.type}:${r.id}`,
      label: r.label,
      group: 'Results',
      icon: iconFor(r.type),
      keywords: r.type,
      run: () => {
        setOpen(false)
        router.push(r.href)
      },
    }))
  }, [searchResults, router, query])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const staticMatched = !q
      ? commands
      : commands.filter(
          (c) => c.label.toLowerCase().includes(q) || (c.keywords ?? '').toLowerCase().includes(q),
        )
    // Server-matched entity results first, then the static navigation/actions.
    return [...searchCommands, ...staticMatched]
  }, [commands, searchCommands, query])

  const groups = useMemo(() => {
    const map = new Map<string, Command[]>()
    for (const c of filtered) {
      if (!map.has(c.group)) map.set(c.group, [])
      map.get(c.group)!.push(c)
    }
    return [...map.entries()]
  }, [filtered])

  // Flat, group-ordered list backing arrow-key navigation.
  const flat = useMemo(() => groups.flatMap(([, cs]) => cs), [groups])

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActive((a) => Math.min(a + 1, flat.length - 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActive((a) => Math.max(a - 1, 0))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        flat[active]?.run()
      }
    },
    [flat, active],
  )

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        className="top-[20%] max-h-[70vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <div className="flex items-center gap-2.5 border-b px-3.5">
          <MagnifyingGlassIcon className="text-muted-foreground size-4 shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search or jump to…"
            aria-label="Command palette"
            className="placeholder:text-muted-foreground h-12 flex-1 bg-transparent text-sm outline-none"
          />
        </div>
        <div ref={listRef} className="max-h-80 overflow-y-auto p-2">
          {flat.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-sm">No results.</p>
          ) : (
            groups.map(([group, cs]) => (
              <div key={group} className="mb-1">
                <p className="text-muted-foreground px-2 py-1 text-xs font-medium">{group}</p>
                {cs.map((c) => {
                  const idx = flat.indexOf(c)
                  const isActive = idx === active
                  return (
                    <button
                      key={c.id}
                      type="button"
                      data-active={isActive}
                      onClick={() => c.run()}
                      onMouseMove={() => setActive(idx)}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-sm',
                        isActive ? 'bg-accent text-accent-foreground' : 'text-foreground',
                      )}
                    >
                      <c.icon className="text-muted-foreground size-4 shrink-0" />
                      <span className="truncate">{c.label}</span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
