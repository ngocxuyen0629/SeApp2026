import type { CSSProperties } from 'react'

const DOTS = ['bg-periwinkle', 'bg-lilac', 'bg-pink', 'bg-peach', 'bg-sky']

/** Endless ticker of large words separated by palette dots. Decorative, so hidden from assistive tech. */
export function Marquee({ words, reverse, seconds = 42, className = '' }: {
  words: string[]; reverse?: boolean; seconds?: number; className?: string
}) {
  const row = (key: string) => (
    <div key={key} className="flex shrink-0 items-center">
      {words.map((w, i) => (
        <div key={w} className="flex items-center">
          <span className={`whitespace-nowrap px-6 font-display text-6xl italic sm:text-8xl ${className}`}>{w}</span>
          <span className={`size-3 rounded-full sm:size-4 ${DOTS[i % DOTS.length]}`} />
        </div>
      ))}
    </div>
  )
  return (
    <div aria-hidden className={`marquee overflow-hidden ${reverse ? 'marquee-reverse' : ''}`}>
      <div className="marquee-track" style={{ '--dur': `${seconds}s` } as CSSProperties}>{row('a')}{row('b')}</div>
    </div>
  )
}
