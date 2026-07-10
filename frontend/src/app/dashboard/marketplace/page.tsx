'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  ArrowRightIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  ClockIcon,
  FlowArrowIcon,
  LightningIcon,
  MagnifyingGlassIcon,
  StackIcon,
  StorefrontIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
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

const ALL = 'All'

function triggerLabel(t: MarketplaceTemplate): string {
  const type = t.definition?.trigger?.type
  if (type === 'cron') return 'Runs on a schedule'
  const piece = t.definition?.trigger?.piece
  return piece && piece !== 'webhook' ? `Triggered by ${piece}` : 'Triggered by webhook'
}

/* ---------- Install dialog ---------- */

function InstallDialog({
  template,
  onOpenChange,
}: {
  template: MarketplaceTemplate | null
  onOpenChange: (open: boolean) => void
}) {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)
  const [installing, setInstalling] = useState(false)
  const [result, setResult] = useState<InstallResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Reset install state at render time when the selected template changes.
  const templateKey = template?.id ?? ''
  const [loadedTemplateKey, setLoadedTemplateKey] = useState(templateKey)
  if (loadedTemplateKey !== templateKey) {
    setLoadedTemplateKey(templateKey)
    setResult(null)
    setError(null)
  }

  useEffect(() => {
    if (!template) return
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch(() => setWorkspaces([]))
  }, [template])

  async function handleInstall() {
    if (!template || !workspaceId) return
    setInstalling(true)
    setError(null)
    try {
      const res = await marketplaceApi.install(template.id, { workspaceId })
      setResult(res)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not install this template.')
    } finally {
      setInstalling(false)
    }
  }

  const steps = template?.definition?.steps ?? []

  return (
    <Dialog open={template !== null} onOpenChange={(o) => !installing && onOpenChange(o)}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        {template && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2.5">
                <span className="text-2xl leading-none">{template.icon ?? '🧩'}</span>
                {template.name}
              </DialogTitle>
              <DialogDescription>{template.description}</DialogDescription>
            </DialogHeader>

            {result ? (
              <div className="space-y-4">
                <Alert variant="success">
                  <CheckCircleIcon weight="fill" />
                  <AlertDescription>
                    Installed as a native flow. Its {result.trigger.kind === 'schedule' ? 'schedule' : 'webhook'}{' '}
                    <span className="font-medium">{result.trigger.name}</span> is ready in Automations.
                  </AlertDescription>
                </Alert>
                <DialogFooter>
                  <Button variant="outline" onClick={() => onOpenChange(false)}>
                    Close
                  </Button>
                  <Button asChild>
                    <Link href={`/dashboard/flows/${result.flow.id}`}>
                      Open flow
                      <ArrowRightIcon />
                    </Link>
                  </Button>
                </DialogFooter>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Flow preview: trigger → steps */}
                <div className="bg-muted/40 space-y-2 rounded-lg border p-3">
                  <div className="text-muted-foreground flex items-center gap-2 text-xs font-medium">
                    <LightningIcon className="text-primary size-3.5" weight="fill" />
                    {triggerLabel(template)}
                  </div>
                  <ol className="space-y-1.5">
                    {steps.map((s, i) => (
                      <li key={s.id} className="flex items-center gap-2 text-sm">
                        <span className="bg-background text-muted-foreground flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-medium tabular-nums">
                          {i + 1}
                        </span>
                        <span className="truncate">{s.name ?? s.action ?? s.piece}</span>
                        <Badge variant="secondary" className="ml-auto shrink-0 font-mono text-[10px]">
                          {s.piece}
                        </Badge>
                      </li>
                    ))}
                  </ol>
                </div>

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

                <DialogFooter>
                  <Button variant="outline" onClick={() => onOpenChange(false)} disabled={installing}>
                    Cancel
                  </Button>
                  <Button onClick={handleInstall} disabled={installing || !workspaceId}>
                    {installing && <CircleNotchIcon className="animate-spin" />}
                    Use template
                  </Button>
                </DialogFooter>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/* ---------- Page ---------- */

function MarketplaceInner() {
  const [templates, setTemplates] = useState<MarketplaceTemplate[] | null>(null)
  const [categories, setCategories] = useState<string[]>([])
  const [category, setCategory] = useState<string>(ALL)
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<MarketplaceTemplate | null>(null)

  useEffect(() => {
    marketplaceApi
      .listTemplates()
      .then(({ templates }) => setTemplates(templates))
      .catch(() => setTemplates([]))
    marketplaceApi
      .listCategories()
      .then(({ categories }) => setCategories(categories))
      .catch(() => setCategories([]))
  }, [])

  const filtered = useMemo(() => {
    if (!templates) return null
    const needle = q.trim().toLowerCase()
    return templates.filter((t) => {
      if (category !== ALL && t.category !== category) return false
      if (!needle) return true
      return (
        t.name.toLowerCase().includes(needle) ||
        (t.description ?? '').toLowerCase().includes(needle) ||
        t.tags.some((tag) => tag.toLowerCase().includes(needle))
      )
    })
  }, [templates, category, q])

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <StorefrontIcon className="text-primary size-6" weight="duotone" />
            Workflows Marketplace
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Prebuilt automations that run natively on Arken — pick one and it becomes a working flow.
          </p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-64">
            <MagnifyingGlassIcon className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <Input
              aria-label="Search templates"
              placeholder="Search templates…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="pl-9"
            />
          </div>
          <Button asChild variant="outline">
            <Link href="/dashboard/flows">
              <FlowArrowIcon />
              <span className="hidden sm:inline">Your flows</span>
            </Link>
          </Button>
        </div>
      </div>

      <div data-reveal className="flex flex-wrap gap-2">
        {[ALL, ...categories].map((c) => (
          <Button
            key={c}
            size="sm"
            variant={category === c ? 'default' : 'outline'}
            onClick={() => setCategory(c)}
          >
            {c}
          </Button>
        ))}
      </div>

      {filtered === null ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-48 rounded-xl" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div data-reveal className="text-muted-foreground rounded-xl border border-dashed py-16 text-center text-sm">
          No templates match your search.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((t) => (
            <Card
              key={t.id}
              data-reveal
              className="group relative flex flex-col transition-shadow hover:shadow-md"
            >
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div className="bg-muted/60 flex size-11 items-center justify-center rounded-xl text-2xl leading-none">
                    {t.icon ?? '🧩'}
                  </div>
                  {t.category && <Badge variant="secondary">{t.category}</Badge>}
                </div>
                <CardTitle className="mt-3 text-base leading-snug">
                  <Link
                    href={`/dashboard/marketplace/${t.id}`}
                    className="hover:text-primary transition-colors before:absolute before:inset-0"
                  >
                    {t.name}
                  </Link>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-4">
                <p className="text-muted-foreground line-clamp-2 flex-1 text-sm">{t.description}</p>
                <div className="text-muted-foreground flex items-center gap-3 text-xs">
                  <span className="inline-flex items-center gap-1">
                    {t.definition?.trigger?.type === 'cron' ? (
                      <ClockIcon className="size-3.5" />
                    ) : (
                      <LightningIcon className="size-3.5" />
                    )}
                    {t.definition?.trigger?.type === 'cron' ? 'Scheduled' : 'Event'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <StackIcon className="size-3.5" />
                    {t.definition?.steps?.length ?? 0} steps
                  </span>
                </div>
                <Button
                  variant="outline"
                  className="group-hover:border-primary/50 relative z-10 w-full"
                  onClick={() => setSelected(t)}
                >
                  Use template
                  <ArrowRightIcon />
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <InstallDialog template={selected} onOpenChange={(o) => !o && setSelected(null)} />
    </Reveal>
  )
}

export default function MarketplacePage() {
  return (
    <Suspense>
      <MarketplaceInner />
    </Suspense>
  )
}
