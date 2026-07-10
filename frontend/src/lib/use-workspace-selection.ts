'use client'

import { useCallback, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import type { Workspace } from '@/lib/platform-api'

const STORAGE_KEY = 'arken.workspaceId'
const URL_PARAM = 'workspace'

/**
 * Shared, persisted workspace selection (Phase A decision).
 *
 * Resolution order once the workspaces list is available:
 *   1. URL search param `workspace` (deep links win)
 *   2. localStorage `arken.workspaceId` (last explicit choice)
 *   3. first RUNNING workspace
 *   4. first workspace
 *   5. '' (no workspaces)
 *
 * A candidate is only used when it exists in the provided list, so a stale
 * URL or storage value falls through gracefully. Explicit selection persists
 * to localStorage and the URL (router.replace, other params preserved) so
 * filtered views stay shareable and survive navigation.
 *
 * Uses `useSearchParams`, so pages adopting this hook must render inside a
 * `<Suspense>` boundary (signup-style wrapper).
 */
export function useWorkspaceSelection(
  workspaces: Workspace[] | null,
): [workspaceId: string, setWorkspaceId: (id: string) => void] {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [workspaceId, setWorkspaceIdState] = useState('')

  const urlWorkspace = searchParams.get(URL_PARAM)

  /* Resolve (and re-resolve) once the list is known or the current selection
   * becomes invalid — e.g. the selected workspace was deleted. */
  useEffect(() => {
    if (workspaces === null) return
    const isValid = (id: string | null): id is string =>
      id !== null && id !== '' && workspaces.some((w) => w.id === id)

    // Synchronizes selection with external state (URL param + localStorage)
    // once the async workspaces list lands. The functional update bails out
    // (returns `current`) on every run after resolution, so no cascade.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWorkspaceIdState((current) => {
      if (isValid(current)) return current
      if (isValid(urlWorkspace)) return urlWorkspace
      let stored: string | null = null
      try {
        stored = window.localStorage.getItem(STORAGE_KEY)
      } catch {
        // Storage unavailable (privacy mode) — fall through to defaults.
      }
      if (isValid(stored)) return stored
      const running = workspaces.find((w) => w.status === 'RUNNING')
      return running?.id ?? workspaces[0]?.id ?? ''
    })
  }, [workspaces, urlWorkspace])

  const setWorkspaceId = useCallback(
    (id: string) => {
      setWorkspaceIdState(id)
      try {
        if (id) window.localStorage.setItem(STORAGE_KEY, id)
        else window.localStorage.removeItem(STORAGE_KEY)
      } catch {
        // Storage unavailable — the in-memory + URL state still works.
      }
      const params = new URLSearchParams(searchParams.toString())
      if (id) params.set(URL_PARAM, id)
      else params.delete(URL_PARAM)
      const qs = params.toString()
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
    },
    [router, pathname, searchParams],
  )

  return [workspaceId, setWorkspaceId]
}
