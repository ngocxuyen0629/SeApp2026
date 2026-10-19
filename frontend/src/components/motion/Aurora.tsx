import type { CSSProperties } from 'react'

const field = (rgb: string, a: number) => `radial-gradient(closest-side, rgb(${rgb} / ${a}), transparent)`

const BLOBS: { cls: string; style: CSSProperties }[] = [
  { cls: 'blob-a', style: { left: '-12%', top: '-30%', width: '62vmax', height: '62vmax', background: field('108 126 225', 0.42) } },
  { cls: 'blob-b', style: { right: '-18%', top: '-5%', width: '58vmax', height: '58vmax', background: field('198 136 235', 0.34) } },
  { cls: 'blob-c', style: { left: '22%', bottom: '-38%', width: '55vmax', height: '55vmax', background: field('251 162 208', 0.26) } },
  { cls: 'blob-a', style: { right: '4%', bottom: '-30%', width: '40vmax', height: '40vmax', background: field('255 196 164', 0.24), animationDelay: '-9s' } },
  { cls: 'blob-b', style: { left: '38%', top: '-22%', width: '34vmax', height: '34vmax', background: field('146 185 227', 0.26), animationDelay: '-14s' } },
]

/** Slowly drifting palette-coloured light, for dark sections. */
export function Aurora({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden className={`aurora ${className}`}>
      {BLOBS.map((b, i) => <div key={i} className={`blob ${b.cls}`} style={b.style} />)}
    </div>
  )
}

/** A single soft glow, for tucking behind a light-section screenshot. `color` is "r g b". */
export function Glow({ color, className = '' }: { color: string; className?: string }) {
  return (
    <div aria-hidden className={`blob blob-c pointer-events-none absolute ${className}`}
      style={{ background: field(color, 0.5) }} />
  )
}
