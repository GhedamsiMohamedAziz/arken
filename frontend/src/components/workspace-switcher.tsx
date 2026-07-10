'use client'

import { useEffect, useState } from 'react'
import { CubeIcon } from '@phosphor-icons/react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { platformApi, type Workspace } from '@/lib/platform-api'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { useAuth } from '@/lib/auth'

/**
 * Global workspace switcher for the top bar. Reads/writes the shared selection
 * (URL `?workspace=` + localStorage `arken.workspaceId`) through
 * {@link useWorkspaceSelection}, so changing it here drives every
 * workspace-scoped page that consumes the same hook — no prop plumbing needed.
 *
 * Renders nothing until at least one workspace exists. Uses `useSearchParams`
 * via the hook, so it must be mounted inside a `<Suspense>` boundary.
 */
export function WorkspaceSwitcher() {
  const { user } = useAuth()
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)

  useEffect(() => {
    if (!user) return
    let active = true
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => {
        if (active) setWorkspaces(workspaces)
      })
      .catch(() => {
        if (active) setWorkspaces([])
      })
    return () => {
      active = false
    }
  }, [user])

  if (!workspaces || workspaces.length === 0) return null

  return (
    <Select value={workspaceId} onValueChange={setWorkspaceId}>
      <SelectTrigger
        aria-label="Current workspace"
        className="bg-muted/50 h-9 w-auto max-w-52 gap-2 border-none shadow-none focus-visible:ring-0"
      >
        <CubeIcon className="text-muted-foreground size-4 shrink-0" />
        <SelectValue placeholder="Workspace" />
      </SelectTrigger>
      <SelectContent>
        {workspaces.map((ws) => (
          <SelectItem key={ws.id} value={ws.id}>
            {ws.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
