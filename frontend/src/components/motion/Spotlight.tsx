import type { CSSProperties, HTMLAttributes } from 'react'

/** A card whose edge lights up where the pointer is (styles: `.spot` in index.css). */
export function SpotCard({ className = '', spot, onPointerMove, ...rest }: HTMLAttributes<HTMLDivElement> & { spot?: string }) {
  return (
    <div {...rest}
      className={`spot ${className}`}
      style={spot ? ({ '--spot': spot } as CSSProperties) : undefined}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`)
        e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`)
        onPointerMove?.(e)
      }} />
  )
}
