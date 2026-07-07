import { cn } from '@/lib/utils'

interface LogoProps {
  /** 'inverse' renders white-on-transparent for the dark brand panel */
  variant?: 'default' | 'inverse'
  size?: 'md' | 'lg'
  className?: string
}

export function Logo({ variant = 'default', size = 'md', className }: LogoProps) {
  const inverse = variant === 'inverse'

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <div
        className={cn(
          'flex shrink-0 items-center justify-center rounded-xl font-bold',
          size === 'lg' ? 'size-9 text-lg' : 'size-8 text-base',
          inverse
            ? 'bg-white text-blue-600'
            : 'bg-gradient-to-br from-blue-500 to-blue-700 text-white shadow-md shadow-blue-500/30',
        )}
      >
        A
      </div>
      <span
        className={cn(
          'font-semibold tracking-tight',
          size === 'lg' ? 'text-xl' : 'text-lg',
          inverse ? 'text-white' : 'text-foreground',
        )}
      >
        Arken
      </span>
    </div>
  )
}
