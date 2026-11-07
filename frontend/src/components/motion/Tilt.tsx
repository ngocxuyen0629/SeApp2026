import { useRef, type PointerEvent, type ReactNode } from 'react'
import { canHover } from './env'

/** Leans toward the pointer in 3D. Keeps still on touch and with reduced motion. */
export function Tilt({ children, max = 7, className }: { children: ReactNode; max?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)

  const move = (e: PointerEvent) => {
    const el = ref.current
    if (!el || !canHover()) return
    const r = el.getBoundingClientRect()
    const px = (e.clientX - r.left) / r.width
    const py = (e.clientY - r.top) / r.height
    el.style.transition = 'transform 0.12s linear'
    el.style.transform = `perspective(1100px) rotateX(${(0.5 - py) * max}deg) rotateY(${(px - 0.5) * max}deg)`
  }
  const leave = () => {
    const el = ref.current
    if (!el) return
    el.style.transition = 'transform 0.9s var(--ease-out)'
    el.style.transform = ''
  }

  return <div ref={ref} onPointerMove={move} onPointerLeave={leave} className={className}>{children}</div>
}
