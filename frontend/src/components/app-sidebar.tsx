'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  BroadcastIcon,
  CaretUpDownIcon,
  SealCheckIcon,
  WebhooksLogoIcon,
  CoinsIcon,
  CubeIcon,
  FlowArrowIcon,
  GaugeIcon,
  GearIcon,
  ListChecksIcon,
  PlugsConnectedIcon,
  HouseIcon,
  LightningIcon,
  CpuIcon,
  QuestionIcon,
  RobotIcon,
  SignOutIcon,
  StorefrontIcon,
  UserIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { useAuth } from '@/lib/auth'
import { approvalsApi } from '@/lib/platform-api'

const NAV_SECTIONS = [
  {
    label: 'Monitor',
    items: [
      { label: 'Overview', href: '/dashboard', icon: HouseIcon },
      { label: 'Cockpit', href: '/dashboard/cockpit', icon: GaugeIcon },
      { label: 'Gather', href: '/dashboard/gather', icon: BroadcastIcon },
    ],
  },
  {
    label: 'Build',
    items: [
      { label: 'Workspaces', href: '/dashboard/workspaces', icon: CubeIcon },
      { label: 'Agents', href: '/dashboard/agents', icon: RobotIcon },
      { label: 'Workflows', href: '/dashboard/workflows', icon: FlowArrowIcon },
      { label: 'Automations', href: '/dashboard/automations', icon: WebhooksLogoIcon },
      { label: 'Marketplace', href: '/dashboard/marketplace', icon: StorefrontIcon },
    ],
  },
  {
    label: 'Operate',
    items: [
      { label: 'Runs', href: '/dashboard/runs', icon: ListChecksIcon },
      { label: 'Approvals', href: '/dashboard/approvals', icon: SealCheckIcon },
    ],
  },
  {
    label: 'Connect',
    items: [{ label: 'Integrations', href: '/dashboard/integrations', icon: PlugsConnectedIcon }],
  },
  {
    label: 'Account',
    items: [
      { label: 'Billing & Usage', href: '/dashboard/costs', icon: CoinsIcon },
      { label: 'Team', href: '/dashboard/team', icon: UsersIcon },
    ],
  },
]

const GENERAL_NAV = [
  { label: 'Settings', href: '/dashboard/settings', icon: GearIcon },
  { label: 'Help & support', href: '/dashboard/help', icon: QuestionIcon },
]

function initialsOf(name: string | undefined): string {
  return (name ?? '?')
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
}

export function AppSidebar() {
  const pathname = usePathname()
  const router = useRouter()
  const { user, logout } = useAuth()
  const [pendingApprovals, setPendingApprovals] = useState(0)

  // Lightweight badge: polls the pending-approvals count every 30s.
  useEffect(() => {
    if (!user) return
    let stopped = false
    const tick = () => {
      approvalsApi
        .countPending()
        .then(({ pending }) => {
          if (!stopped) setPendingApprovals(pending)
        })
        .catch(() => undefined)
    }
    tick()
    const timer = setInterval(tick, 30_000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [user])

  function handleLogout() {
    logout()
    router.push('/login')
  }

  return (
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href="/dashboard">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-blue-700 text-white shadow-md shadow-blue-500/30">
                  <LightningIcon weight="fill" className="size-4" />
                </div>
                <span className="text-base font-semibold tracking-tight">Arken</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        {NAV_SECTIONS.map((section) => (
          <SidebarGroup key={section.label}>
            <SidebarGroupLabel>{section.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {section.items.map((item) => (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      asChild
                      isActive={
                        item.href === '/dashboard'
                          ? pathname === item.href
                          : pathname.startsWith(item.href)
                      }
                      tooltip={item.label}
                    >
                      <Link href={item.href}>
                        <item.icon />
                        <span>{item.label}</span>
                      </Link>
                    </SidebarMenuButton>
                    {item.href === '/dashboard/approvals' && pendingApprovals > 0 && (
                      <SidebarMenuBadge className="bg-primary/10 text-primary rounded-full">
                        {pendingApprovals}
                      </SidebarMenuBadge>
                    )}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}

        {user?.isPlatformAdmin && (
          <SidebarGroup>
            <SidebarGroupLabel>Admin</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    isActive={pathname.startsWith('/dashboard/admin/triggers')}
                    tooltip="Trigger runs"
                  >
                    <Link href="/dashboard/admin/triggers">
                      <LightningIcon />
                      <span>Trigger runs</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    isActive={pathname.startsWith('/dashboard/admin/models')}
                    tooltip="Models"
                  >
                    <Link href="/dashboard/admin/models">
                      <CpuIcon />
                      <span>Models</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        <SidebarGroup>
          <SidebarGroupLabel>General</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {GENERAL_NAV.map((item) => (
                <SidebarMenuItem key={item.href}>
                  <SidebarMenuButton
                    asChild
                    isActive={pathname === item.href}
                    tooltip={item.label}
                  >
                    <Link href={item.href}>
                      <item.icon />
                      <span>{item.label}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton
                  size="lg"
                  className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                >
                  <Avatar className="size-8">
                    {user?.avatarUrl && <AvatarImage src={user.avatarUrl} alt={user.name} />}
                    <AvatarFallback className="bg-primary/10 text-primary text-xs font-semibold">
                      {initialsOf(user?.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{user?.name}</span>
                    <span className="text-muted-foreground truncate text-xs">
                      {user?.email}
                    </span>
                  </div>
                  <CaretUpDownIcon className="ml-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                className="w-(--radix-dropdown-menu-trigger-width) min-w-56"
                side="top"
                align="start"
                sideOffset={4}
              >
                <DropdownMenuLabel className="font-normal">
                  <div className="grid text-sm leading-tight">
                    <span className="truncate font-medium">{user?.name}</span>
                    <span className="text-muted-foreground truncate text-xs">
                      {user?.email}
                    </span>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/dashboard/settings?tab=profile">
                    <UserIcon />
                    Account
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={handleLogout}>
                  <SignOutIcon />
                  Log out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  )
}
