import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import { Loader2, Sparkles } from 'lucide-react'
import type { Paper } from '@/types'

export const stagger = (i: number) => ({ '--i': i }) as CSSProperties
export const CARD = 'card-in rounded-2xl border border-line bg-surface p-4 transition-[box-shadow,transform,border-color] duration-300 hover:border-lilac/50 hover:shadow-pop'
export const H3 = 'font-sans text-[0.95rem] font-semibold leading-snug tracking-normal'
export const SUMMARY = 'cursor-pointer text-xs font-medium text-brand transition-colors hover:text-brand-hover'
/** Small caps label used for the sections inside a detail view. */
export const SECTION = 'font-mono text-[0.68rem] font-medium uppercase tracking-[0.08em] text-ink-faint'

const TONE_TEXT = { neutral: 'text-ink', ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', brand: 'text-brand' } as const

/** One number with a label: the first thing a results tab shows. */
export function Stat({ label, value, hint, tone = 'neutral' }: { label: string; value: ReactNode; hint?: string; tone?: keyof typeof TONE_TEXT }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface px-3.5 py-3">
      <p className="truncate text-xs text-ink-soft">{label}</p>
      <p className={clsx('tabular mt-0.5 font-display text-[1.65rem] leading-none', TONE_TEXT[tone])}>{value}</p>
      {hint && <p className="mt-1 truncate text-[0.7rem] text-ink-faint">{hint}</p>}
    </div>
  )
}

export function StatRow({ children }: { children: ReactNode }) {
  return <div className="mb-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">{children}</div>
}

/** Best-ranked first; papers without a rank fall back to how well they match the idea. */
export function byRank(a: Paper, b: Paper) {
  if (a.rank && b.rank) return a.rank.rank - b.rank.rank
  if (a.rank || b.rank) return a.rank ? -1 : 1
  return b.relevance - a.relevance
}

const RANK_LABELS: Record<string, string> = {
  completeness: 'Fields reported', evidence: 'Backed by quotes', confidence: 'Extraction confidence',
  citations: 'Citations', recency: 'Recency',
}

export function RankBadge({ rank }: { rank: NonNullable<Paper['rank']> }) {
  const why = Object.entries(rank.breakdown).map(([k, v]) => `${RANK_LABELS[k] ?? k}: ${v}`).join('\n')
  return (
    <span className="tabular inline-flex items-center rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand"
      title={`Score ${rank.score}/100\n${why}`} aria-label={`Rank ${rank.rank}, score ${rank.score} out of 100`}>
      #{rank.rank}
    </span>
  )
}

/** A row of choices that narrows a list; each choice says how many items it holds. */
export function Chips<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (v: T) => void; options: { id: T; label: string; count: number }[]
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}
          className={clsx('h-8 rounded-full border px-3 text-xs font-medium transition-colors',
            value === o.id ? 'border-brand bg-brand text-white' : 'border-line-strong bg-surface text-ink-soft hover:border-brand hover:text-brand')}>
          {o.label} <span className="tabular opacity-70">{o.count}</span>
        </button>
      ))}
    </div>
  )
}

/** Asks the assistant to do (or redo) the work of a tab. Disabled while it is already busy. */
export function AskButton({ children, onClick, busy }: { children: ReactNode; onClick: () => void; busy: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={busy}
      className="btn-aurora inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold disabled:opacity-50">
      {busy ? <Loader2 aria-hidden size={14} className="animate-spin" /> : <Sparkles aria-hidden size={14} />}
      {children}
    </button>
  )
}

/** Filters on the left, the tab's main action on the right. */
export function Toolbar({ children, action }: { children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
      {action}
    </div>
  )
}
