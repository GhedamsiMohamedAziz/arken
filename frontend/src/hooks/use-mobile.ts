import * as React from "react"

const MOBILE_BREAKPOINT = 768

export function useIsMobile() {
  // Subscribe to the media query via an external store — no setState-in-effect,
  // and SSR renders as desktop (false) until the client snapshot resolves.
  return React.useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
      mql.addEventListener("change", onChange)
      return () => mql.removeEventListener("change", onChange)
    },
    () => window.innerWidth < MOBILE_BREAKPOINT,
    () => false,
  )
}
