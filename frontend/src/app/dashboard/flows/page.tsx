'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRightIcon, FlowArrowIcon, PlusIcon, StorefrontIcon } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { marketplaceApi, platformApi, type InstalledFlow, type Workspace } from '@/lib/platform-api'

function FlowsInner() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId] = useWorkspaceSelection(workspaces)
  const [flows, setFlows] = useState<InstalledFlow[] | null>(null)

  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch(() => setWorkspaces([]))
  }, [])

  const [loadedWorkspaceId, setLoadedWorkspaceId] = useState(workspaceId)
  if (loadedWorkspaceId !== workspaceId) {
    setLoadedWorkspaceId(workspaceId)
    if (workspaceId) setFlows(null)
  }

  useEffect(() => {
    if (!workspaceId) return
    marketplaceApi
      .listFlows(workspaceId)
      .then(({ flows }) => setFlows(flows))
      .catch(() => setFlows([]))
  }, [workspaceId])

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <FlowArrowIcon className="text-primary size-6" weight="duotone" />
            Flows
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Native automations installed from the Marketplace — running on Arken.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/dashboard/marketplace">
              <StorefrontIcon />
              Browse Marketplace
            </Link>
          </Button>
          <Button asChild>
            <Link href="/dashboard/flows/new">
              <PlusIcon />
              New flow
            </Link>
          </Button>
        </div>
      </div>

      {flows === null ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
        </div>
      ) : flows.length === 0 ? (
        <Card data-reveal className="border-dashed">
          <CardContent className="flex flex-col items-center gap-3 py-14 text-center">
            <div className="bg-muted/60 flex size-12 items-center justify-center rounded-2xl">
              <FlowArrowIcon className="text-muted-foreground size-6" />
            </div>
            <div>
              <p className="font-medium">No flows yet</p>
              <p className="text-muted-foreground mt-1 text-sm">
                Install a template from the Marketplace to get a working flow in seconds.
              </p>
            </div>
            <Button asChild>
              <Link href="/dashboard/marketplace">
                Browse Marketplace
                <ArrowRightIcon />
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div data-reveal className="space-y-3">
          {flows.map((flow) => (
            <Link key={flow.id} href={`/dashboard/flows/${flow.id}`} className="block">
              <Card className="hover:border-primary/40 transition-colors">
                <CardContent className="flex items-center gap-4 py-4">
                  <div className="bg-primary/10 flex size-10 shrink-0 items-center justify-center rounded-xl">
                    <FlowArrowIcon className="text-primary size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{flow.name}</p>
                    {flow.description && (
                      <p className="text-muted-foreground line-clamp-1 text-sm">{flow.description}</p>
                    )}
                  </div>
                  {flow.templateId && (
                    <Badge variant="secondary" className="hidden sm:inline-flex">
                      from template
                    </Badge>
                  )}
                  <ArrowRightIcon className="text-muted-foreground size-4 shrink-0" />
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </Reveal>
  )
}

export default function FlowsPage() {
  return (
    <Suspense>
      <FlowsInner />
    </Suspense>
  )
}
