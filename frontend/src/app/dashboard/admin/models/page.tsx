'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  ArrowClockwiseIcon,
  CircleNotchIcon,
  CpuIcon,
  PencilSimpleIcon,
  PlusIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { EmptyCta } from '@/components/empty-cta'
import { Reveal } from '@/components/reveal'
import { useAuth } from '@/lib/auth'
import {
  AdminModelPricing,
  ModelProvider,
  adminModelsApi,
} from '@/lib/platform-api'

const PROVIDERS: ModelProvider[] = ['anthropic', 'openai']

const PROVIDER_STYLE: Record<string, string> = {
  anthropic: 'bg-orange-500/10 text-orange-700 dark:text-orange-400',
  openai: 'bg-teal-500/10 text-teal-700 dark:text-teal-400',
}

const PROVIDER_LABEL: Record<ModelProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
}

interface FormState {
  id: string | null // null = create
  model: string
  provider: ModelProvider
  inputPerMTokUsd: string
  outputPerMTokUsd: string
}

const EMPTY_FORM: FormState = {
  id: null,
  model: '',
  provider: 'anthropic',
  inputPerMTokUsd: '',
  outputPerMTokUsd: '',
}

function formatRate(usd: number): string {
  return `$${usd.toLocaleString('en-US', { maximumFractionDigits: 6 })}`
}

export default function AdminModelsPage() {
  const { user } = useAuth()
  const [models, setModels] = useState<AdminModelPricing[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await adminModelsApi.list()
      setModels(res.models)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load the model catalog.')
    }
  }, [])

  async function refresh() {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  useEffect(() => {
    let active = true
    adminModelsApi
      .list()
      .then((res) => {
        if (!active) return
        setModels(res.models)
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load the model catalog.')
      })
    return () => {
      active = false
    }
  }, [])

  async function toggleEnabled(row: AdminModelPricing) {
    setTogglingId(row.id)
    try {
      const res = await adminModelsApi.update(row.id, { enabled: !row.enabled })
      setModels((prev) =>
        prev ? prev.map((m) => (m.id === row.id ? res.model : m)) : prev,
      )
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update the model.')
    } finally {
      setTogglingId(null)
    }
  }

  async function submitForm() {
    if (!form) return
    const inputRate = Number(form.inputPerMTokUsd)
    const outputRate = Number(form.outputPerMTokUsd)
    if (!form.id && !form.model.trim()) {
      setFormError('Model id is required.')
      return
    }
    if (!Number.isFinite(inputRate) || inputRate < 0 || !Number.isFinite(outputRate) || outputRate < 0) {
      setFormError('Prices must be non-negative numbers (USD per 1M tokens).')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      if (form.id) {
        const res = await adminModelsApi.update(form.id, {
          provider: form.provider,
          inputPerMTokUsd: inputRate,
          outputPerMTokUsd: outputRate,
        })
        setModels((prev) =>
          prev ? prev.map((m) => (m.id === form.id ? res.model : m)) : prev,
        )
      } else {
        const res = await adminModelsApi.create({
          model: form.model.trim(),
          provider: form.provider,
          inputPerMTokUsd: inputRate,
          outputPerMTokUsd: outputRate,
        })
        setModels((prev) => {
          const next = prev ? [...prev, res.model] : [res.model]
          return next.sort((a, b) => a.model.localeCompare(b.model))
        })
      }
      setForm(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save the model.')
    } finally {
      setSaving(false)
    }
  }

  if (user && !user.isPlatformAdmin) {
    return (
      <Card>
        <CardContent className="flex min-h-64 flex-col items-center justify-center gap-2 text-center">
          <ShieldCheckIcon className="text-muted-foreground size-10" />
          <h2 className="text-lg font-semibold">Platform admin only</h2>
          <p className="text-muted-foreground max-w-sm text-sm">
            The model catalog controls pricing for every tenant and requires
            platform administrator access.
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <CpuIcon weight="fill" className="text-primary size-6" />
            Model catalog
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            LLM models agents may use, and their pricing (USD per 1M tokens) — all tenants
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="Refresh"
            disabled={refreshing}
            onClick={() => refresh()}
          >
            {refreshing ? <CircleNotchIcon className="animate-spin" /> : <ArrowClockwiseIcon />}
          </Button>
          <Button
            onClick={() => {
              setFormError(null)
              setForm(EMPTY_FORM)
            }}
          >
            <PlusIcon />
            Add model
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card data-reveal>
        <CardContent>
          {models === null ? (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : models.length === 0 ? (
            <EmptyCta
              size="card"
              icon={CpuIcon}
              title="No models yet"
              body="Add a model to the catalog so agents can use it — pricing applies to every tenant."
              action={
                <Button
                  onClick={() => {
                    setFormError(null)
                    setForm(EMPTY_FORM)
                  }}
                >
                  <PlusIcon />
                  Add model
                </Button>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Model</TableHead>
                  <TableHead>Provider</TableHead>
                  <TableHead className="text-right">Input / MTok</TableHead>
                  <TableHead className="text-right">Output / MTok</TableHead>
                  <TableHead>Enabled</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {models.map((row) => (
                  <TableRow key={row.id} className={row.enabled ? undefined : 'opacity-60'}>
                    <TableCell className="font-medium">{row.model}</TableCell>
                    <TableCell>
                      <Badge
                        className={`border-0 font-medium ${PROVIDER_STYLE[row.provider] ?? ''}`}
                      >
                        {PROVIDER_LABEL[row.provider] ?? row.provider}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatRate(row.inputPerMTokUsd)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatRate(row.outputPerMTokUsd)}
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={row.enabled}
                        disabled={togglingId === row.id}
                        onCheckedChange={() => toggleEnabled(row)}
                        aria-label={`Toggle ${row.model}`}
                      />
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${row.model}`}
                        onClick={() => {
                          setFormError(null)
                          setForm({
                            id: row.id,
                            model: row.model,
                            provider: row.provider,
                            inputPerMTokUsd: String(row.inputPerMTokUsd),
                            outputPerMTokUsd: String(row.outputPerMTokUsd),
                          })
                        }}
                      >
                        <PencilSimpleIcon />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Create / edit dialog */}
      <Dialog open={form !== null} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="sm:max-w-md">
          {form && (
            <>
              <DialogHeader>
                <DialogTitle>{form.id ? `Edit ${form.model}` : 'Add model'}</DialogTitle>
                <DialogDescription>
                  Prices are in USD per 1 million tokens. Disabled models cannot be
                  assigned to agents.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                {!form.id && (
                  <div className="space-y-1.5">
                    <Label htmlFor="model-id">Model id</Label>
                    <Input
                      id="model-id"
                      value={form.model}
                      onChange={(e) => setForm({ ...form, model: e.target.value })}
                      placeholder="claude-sonnet-4-6"
                    />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="provider">Provider</Label>
                  <Select
                    value={form.provider}
                    onValueChange={(v) => setForm({ ...form, provider: v as ModelProvider })}
                  >
                    <SelectTrigger id="provider" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PROVIDERS.map((p) => (
                        <SelectItem key={p} value={p}>
                          {PROVIDER_LABEL[p] ?? p}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="in-rate">Input $ / MTok</Label>
                    <Input
                      id="in-rate"
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.inputPerMTokUsd}
                      onChange={(e) => setForm({ ...form, inputPerMTokUsd: e.target.value })}
                      placeholder="3"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="out-rate">Output $ / MTok</Label>
                    <Input
                      id="out-rate"
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.outputPerMTokUsd}
                      onChange={(e) => setForm({ ...form, outputPerMTokUsd: e.target.value })}
                      placeholder="15"
                    />
                  </div>
                </div>

                {formError && (
                  <Alert variant="destructive">
                    <WarningCircleIcon />
                    <AlertDescription>{formError}</AlertDescription>
                  </Alert>
                )}
              </div>

              <DialogFooter>
                <Button variant="outline" onClick={() => setForm(null)} disabled={saving}>
                  Cancel
                </Button>
                <Button onClick={submitForm} disabled={saving}>
                  {saving && <CircleNotchIcon className="animate-spin" />}
                  {form.id ? 'Save changes' : 'Add model'}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Reveal>
  )
}
