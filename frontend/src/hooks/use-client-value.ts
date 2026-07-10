import { useSyncExternalStore } from 'react'

// A store that never changes after hydration: subscribe is a no-op, so React
// reads the snapshot once on the client and the server fallback during SSR.
const noopSubscribe = () => () => {}

/**
 * Read a client-only value (navigator, window, storage…) without a
 * setState-in-effect. Returns `serverFallback` during SSR/first paint, then the
 * real client value — with no hydration mismatch and no cascading render.
 */
export function useClientValue<T>(get: () => T, serverFallback: T): T {
  return useSyncExternalStore(noopSubscribe, get, () => serverFallback)
}

/** True once mounted on the client; false during SSR. Hydration-safe. */
export function useMounted(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
}
