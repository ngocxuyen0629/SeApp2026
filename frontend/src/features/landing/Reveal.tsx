import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

/** Slides its children in (and un-blurs them) the first time they scroll into view. Styles live in index.css. */
export function Reveal({ from = 'up', delay = 0, className, children }: {
  from?: 'left' | 'right' | 'up' | 'zoom'; delay?: number; className?: string; children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (!('IntersectionObserver' in window)) { setShown(true); return }
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { setShown(true); io.disconnect() }
    }, { threshold: 0.15, rootMargin: '0px 0px -6% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <div ref={ref} data-reveal={from} data-in={shown} className={className}
      style={{ '--d': `${delay}s` } as CSSProperties}>
      {children}
    </div>
  )
}
