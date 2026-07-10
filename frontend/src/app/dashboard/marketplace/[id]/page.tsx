'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  ClockIcon,
  LightningIcon,
  StackIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { ApiError } from '@/lib/api'
import {
  marketplaceApi,
  platformApi,
  type InstallResult,
  type MarketplaceTemplate,
  type Workspace,
} from '@/lib/platform-api'

function TemplateDetailInner() {
  const params = useParams<{ id: string }>()
  const id = params.id
  const [template, setTemplate] = useState<MarketplaceTemplate | null>(null)
  const [notFound, setNotFound] = useState(false)

  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)
  const [installing, setInstalling] = useState(false)
  const [result, setResult] = useState<InstallResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    marketplaceApi
      .getTemplate(id)
      .then(({ template }) => setTemplate(template))
      .catch(() => setNotFound(true))
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch(() => setWorkspaces([]))
  }, [id])

  async function handleInstall() {
    if (!template || !workspaceId) return
    setInstalling(true)
    setError(null)
    try {
      setResult(await marketplaceApi.install(template.id, { workspaceId }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not install this template.')
    } finally {
      setInstalling(false)
    }
  }

  if (notFound) {
    return (
      <div className="text-muted-foreground py-16 text-center text-sm">
        Template not found.{' '}
        <Link href="/dashboard/marketplace" className="text-primary underline">
          Back to Marketplace
        </Link>
      </div>
    )
  }

  const steps = template?.definition?.steps ?? []
  const isCron = template?.definition?.trigger?.type === 'cron'

  return (
    <Reveal className="mx-auto w-full max-w-2xl space-y-6">
      <div data-reveal>
        <Link
          href="/dashboard/marketplace"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeftIcon className="size-4" />
          Marketplace
        </Link>
        {template ? (
          <div className="mt-3 flex items-start gap-4">
            <div className="bg-muted/60 flex size-14 shrink-0 items-center justify-center rounded-2xl text-3xl leading-none">
              {template.icon ?? '🧩'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-semibold tracking-tight">{template.name}</h1>
                {template.category && <Badge variant="secondary">{template.category}</Badge>}
              </div>
              <p className="text-muted-foreground mt-1 text-sm">{template.description}</p>
              <div className="text-muted-foreground mt-2 flex items-center gap-3 text-xs">
                <span className="inline-flex items-center gap-1">
                  {isCron ? <ClockIcon className="size-3.5" /> : <LightningIcon className="size-3.5" />}
                  {isCron ? 'Scheduled' : 'Event-triggered'}
                </span>
                <span className="inline-flex items-center gap-1">
                  <StackIcon className="size-3.5" />
                  {steps.length} steps
                </span>
              </div>
              {template.tags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {template.tags.map((tag) => (
                    <Badge key={tag} variant="outline" className="font-normal">
                      {tag}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <Skeleton className="mt-3 h-20 w-full rounded-xl" />
        )}
      </div>

      {/* Flow */}
      <Card data-reveal>
        <CardHeader>
          <CardTitle className="text-base">What it does</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="text-muted-foreground flex items-center gap-2 text-xs font-medium">
            <LightningIcon className="text-primary size-3.5" weight="fill" />
            {isCron
              ? 'Runs on a schedule'
              : `Triggered by ${template?.definition?.trigger?.piece ?? 'webhook'}`}
          </div>
          <ol className="space-y-1.5">
            {steps.map((s, i) => (
              <li key={s.id} className="flex items-center gap-2 text-sm">
                <span className="bg-muted text-muted-foreground flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium tabular-nums">
                  {i + 1}
                </span>
                <span className="truncate">{s.name ?? s.action ?? s.piece}</span>
                <Badge variant="secondary" className="ml-auto shrink-0 font-mono text-[10px]">
                  {s.piece}
                </Badge>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {/* Install */}
      <Card data-reveal>
        <CardHeader>
          <CardTitle className="text-base">Use this template</CardTitle>
        </CardHeader>
        <CardContent>
          {result ? (
            <div className="space-y-4">
              <Alert variant="success">
                <CheckCircleIcon weight="fill" />
                <AlertDescription>
                  Installed as a native flow. Its{' '}
                  {result.trigger.kind === 'schedule' ? 'schedule' : 'webhook'}{' '}
                  <span className="font-medium">{result.trigger.name}</span> is ready.
                </AlertDescription>
              </Alert>
              <div className="flex justify-end gap-2">
                <Button asChild variant="outline">
                  <Link href="/dashboard/marketplace">Back to Marketplace</Link>
                </Button>
                <Button asChild>
                  <Link href={`/dashboard/flows/${result.flow.id}`}>
                    Open flow
                    <ArrowRightIcon />
                  </Link>
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {error && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-2">
                <Label htmlFor="ws">Install into workspace</Label>
                <Select value={workspaceId} onValueChange={setWorkspaceId}>
                  <SelectTrigger id="ws" className="w-full">
                    <SelectValue placeholder="Choose a workspace" />
                  </SelectTrigger>
                  <SelectContent>
                    {(workspaces ?? []).map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        {w.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex justify-end">
                <Button onClick={handleInstall} disabled={installing || !workspaceId || !template}>
                  {installing && <CircleNotchIcon className="animate-spin" />}
                  Use template
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </Reveal>
  )
}

export default function TemplateDetailPage() {
  return (
    <Suspense>
      <TemplateDetailInner />
    </Suspense>
  )
}
