'use client'

import { useRef, type ReactNode } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'

gsap.registerPlugin(useGSAP)

interface RevealProps {
  children: ReactNode
  className?: string
  /** Delay in seconds between each [data-reveal] element */
  stagger?: number
}

/**
 * Animates every descendant marked with `data-reveal` in a staggered
 * fade-up when the component mounts.
 */
export function Reveal({ children, className, stagger = 0.08 }: RevealProps) {
  const scope = useRef<HTMLDivElement>(null)

  useGSAP(
    () => {
      gsap.fromTo(
        '[data-reveal]',
        { y: 24, autoAlpha: 0 },
        {
          y: 0,
          autoAlpha: 1,
          duration: 0.7,
          ease: 'power3.out',
          stagger,
          clearProps: 'transform,visibility,opacity',
        },
      )
    },
    { scope },
  )

  return (
    <div ref={scope} className={className}>
      {children}
    </div>
  )
}
