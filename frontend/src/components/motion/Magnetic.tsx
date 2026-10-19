import { useRef, type PointerEvent, type ReactNode } from 'react'
import { canHover } from './env'

/** Pulls its child a little toward the pointer, then springs back. No-op on touch and reduced motion. */
export function Magnetic({ children, strength = 0.3, className }: { children: ReactNode; strength?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)

  const move = (e: PointerEvent) => {
    const el = ref.current
    if (!el || !canHover()) return
    const r = el.getBoundingClientRect()
    const dx = e.clientX - (r.left + r.width / 2)
    const dy = e.clientY - (r.top + r.height / 2)
    el.style.transition = 'transform 0.15s linear'
    el.style.transform = `translate3d(${dx * strength}px, ${dy * strength}px, 0)`
  }
  const leave = () => {
    const el = ref.current
    if (!el) return
    el.style.transition = 'transform 0.7s var(--ease-spring)'
    el.style.transform = ''
  }

  return (
    <div ref={ref} className={className} style={{ display: 'inline-block' }} onPointerMove={move} onPointerLeave={leave}>
      {children}
    </div>
  )
}
