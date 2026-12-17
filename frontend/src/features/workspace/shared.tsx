import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ExternalLink, Loader2, Sparkles, type LucideIcon } from 'lucide-react'
import type { Paper } from '@/types'

export const stagger = (i: number) => ({ '--i': i }) as CSSProperties
export const CARD = 'card-in rounded-2xl border border-line bg-surface p-4 transition-[box-shadow,transform,border-color] duration-300 hover:border-lilac/50 hover:shadow-pop'
export const H3 = 'font-sans text-[0.95rem] font-semibold leading-snug tracking-normal'
export const SUMMARY = 'cursor-pointer text-xs font-medium text-brand transition-colors hover:text-brand-hover'
/** Small caps label used for the sections inside a detail view. */
export const SECTION = 'font-mono text-[0.68rem] font-medium uppercase tracking-[0.08em] text-ink-faint'

export function PaperSourceLink({ url }: { url: string }) {
  if (!/^https?:\/\//i.test(url)) return null
  return <a href={url} target="_blank" rel="noreferrer"
    className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs font-medium text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand">
    Open source <ExternalLink aria-hidden size={12} />
  </a>
}

export function StepProgress({ steps, running, label, className, error }: {
  steps: string[]; running: boolean; label: string; className?: string; error?: boolean
}) {
  return <section aria-label={label} className={className}>
    <div role={error ? 'alert' : 'status'} className={clsx('flex items-center gap-2 font-medium', error ? 'text-bad' : 'text-brand')}>
      {running && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-brand motion-safe:animate-pulse" />}
      {steps.at(-1)}
    </div>
    {steps.length > 1 && <details className="group/steps mt-1 text-xs text-ink-soft">
      <summary className="inline-flex cursor-pointer items-center gap-1 rounded py-1">
        <ChevronDown aria-hidden="true" size={12} className="group-open/steps:rotate-180" />Previous steps
      </summary>
      <ol className="mt-1 space-y-1">
        {steps.slice(0, -1).map((step, index) => (
          <li key={index} className="flex items-center gap-2"><Check aria-hidden="true" className="size-3 shrink-0" />{step}</li>
        ))}
      </ol>
    </details>}
  </section>
}

export function AnimatedCollapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [retained, setRetained] = useState(open)
  useEffect(() => {
    if (open) { setRetained(true); return }
    if (!retained) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setRetained(false); return }
    const timer = window.setTimeout(() => setRetained(false), 260)
    return () => window.clearTimeout(timer)
  }, [open, retained])
  return <div className="workspace-detail-expand" data-expanded={open} aria-hidden={!open} inert={!open}>
    <div>{(open || retained) && children}</div>
  </div>
}

const TONE = {
  neutral: { chip: 'bg-sunken text-ink-soft', num: 'text-ink', face: 'bg-sunken/70', line: '#8a93b8', pill: 'bg-sunken text-ink-soft' },
  brand: { chip: 'bg-brand-soft text-brand', num: 'text-ink', face: 'bg-brand-soft/70', line: '#4263d8', pill: 'bg-brand-soft text-brand' },
  ok: { chip: 'bg-ok-bg text-ok', num: 'text-ink', face: 'bg-ok-bg/60', line: '#14a38b', pill: 'bg-ok-bg text-ok' },
  warn: { chip: 'bg-warn-bg text-warn', num: 'text-ink', face: 'bg-warn-bg/70', line: '#f08a6b', pill: 'bg-warn-bg text-warn' },
  bad: { chip: 'bg-bad-bg text-bad', num: 'text-ink', face: 'bg-bad-bg/60', line: '#e5566b', pill: 'bg-bad-bg text-bad' },
} as const

/** Decorative trend line on a tinted tile (carries no data; the number beside it does). */
const WAVES = ['M2 34 C14 8, 24 40, 36 22 S52 6, 58 12', 'M2 38 C16 34, 24 18, 36 16 S50 8, 58 4', 'M2 22 C18 22, 30 22, 58 22', 'M2 8 C14 14, 22 36, 36 30 S52 34, 58 40']
const waveFor = (label: string) => WAVES[[...label].reduce((n, c) => n + c.charCodeAt(0), 0) % WAVES.length]

/**
 * One number with a label: the first thing a results tab shows. A white card, a tinted tile with a trend line,
 * a large figure and a hint pill make the row scannable at a glance without changing the number.
 */
export function Stat({ label, value, hint, tone = 'neutral', icon: Icon, bar }: {
  label: string; value: ReactNode; hint?: string; tone?: keyof typeof TONE; icon?: LucideIcon; bar?: number
}) {
  const t = TONE[tone]
  return (
    <div className="group relative min-w-0 overflow-hidden rounded-2xl bg-surface p-4 shadow-[var(--shadow-card)] transition-[transform,box-shadow] duration-300 hover:-translate-y-0.5 hover:shadow-pop">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 break-words text-[0.72rem] font-semibold uppercase leading-tight tracking-[0.07em] text-ink-faint">{label}</p>
        {Icon && <span aria-hidden className={clsx('flex size-8 shrink-0 items-center justify-center rounded-xl', t.chip)}><Icon size={16} /></span>}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <span aria-hidden className={clsx('flex h-14 w-16 min-w-0 items-center justify-center rounded-xl', t.face)}>
          <svg viewBox="0 0 60 44" className="h-10 w-full max-w-12" fill="none">
            <path d={waveFor(label)} stroke={t.line} strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        </span>
        <p className={clsx('tabular shrink-0 font-display text-[2.25rem] leading-none', t.num)}>{value}</p>
      </div>
      {bar !== undefined && <ProgressBar percent={bar} color={t.line} className="mt-3" />}

      {hint && <p className={clsx('mt-3 inline-block max-w-full truncate rounded-md px-2 py-0.5 text-[0.7rem] font-medium', t.pill)}>{hint}</p>}
    </div>
  )
}

const BAR_COLORS = ['#5b5bd6', '#f9a98f', '#f58bd8', '#14a38b']
/** A stable accent for an item, so the same project keeps the same bar colour. */
export const accentFor = (key: string) => BAR_COLORS[[...key].reduce((n, c) => n + c.charCodeAt(0), 0) % BAR_COLORS.length]

/** Slim rounded progress bar with a coloured fill. Decorative: the percentage is always shown as text nearby. */
export function ProgressBar({ percent, color = BAR_COLORS[0], className }: { percent: number; color?: string; className?: string }) {
  return (
    <span aria-hidden className={clsx('block h-2 overflow-hidden rounded-full bg-sunken', className)}>
      <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${Math.max(0, Math.min(100, percent))}%`, background: color }} />
    </span>
  )
}

/** Donut gauge with the figure in the middle; the segment colours follow the palette (indigo done, salmon rest). */
export function ProgressRing({ percent, label, size = 120 }: { percent: number; label?: string; size?: number }) {
  const r = 46, c = 2 * Math.PI * r, pct = Math.max(0, Math.min(100, percent))
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${pct} percent${label ? ` ${label}` : ''}`}>
      <svg viewBox="0 0 120 120" className="size-full -rotate-90">
        <circle cx="60" cy="60" r={r} fill="none" stroke="#f9a98f" strokeOpacity="0.35" strokeWidth="11" />
        <circle cx="60" cy="60" r={r} fill="none" stroke="#5b5bd6" strokeWidth="11" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} className="transition-[stroke-dashoffset] duration-700" />
      </svg>
      <span aria-hidden className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="tabular font-display text-3xl leading-none text-ink">{pct}<span className="text-base text-ink-soft">%</span></span>
        {label && <span className="mt-1 text-[0.65rem] font-semibold uppercase tracking-wider text-ink-faint">{label}</span>}
      </span>
    </div>
  )
}

export function StatRow({ children }: { children: ReactNode }) {
  return <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">{children}</div>
}

/** Best-ranked first; keep the existing order for unranked papers. */
export function byRank(a: Paper, b: Paper) {
  if (a.rank && b.rank) return a.rank.rank - b.rank.rank
  if (a.rank || b.rank) return a.rank ? -1 : 1
  return 0
}

const RANK_LABELS: Record<string, string> = {
  completeness: 'Fields reported', evidence: 'Backed by quotes', confidence: 'Extraction confidence',
  citations: 'Citations', recency: 'Recency',
}

export function RankBadge({ rank }: { rank: NonNullable<Paper['rank']> }) {
  const why = Object.entries(rank.breakdown).map(([k, v]) => `${RANK_LABELS[k] ?? k}: ${v}`).join('\n')
  return (
    <span className="tabular inline-flex items-center rounded-full bg-brand px-2 py-0.5 text-xs font-semibold text-white"
      title={`Score ${rank.score}/100\n${why}`} aria-label={`Rank ${rank.rank}, score ${rank.score} out of 100`}>
      #{rank.rank}
    </span>
  )
}

/** A row of choices that narrows a list, with optional item counts. */
export function Chips<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (v: T) => void; options: { id: T; label: string; count?: number }[]
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}
          className={clsx('h-8 rounded-full border px-3 text-xs font-medium transition-colors',
            value === o.id ? 'border-brand bg-brand text-white' : 'border-line-strong bg-surface text-ink-soft hover:border-brand hover:text-brand')}>
          {o.label}{o.count !== undefined && <> <span className="tabular opacity-70">{o.count}</span></>}
        </button>
      ))}
    </div>
  )
}

/** Asks the assistant to do (or redo) the work of a tab. Disabled while it is already busy. */
export function AskButton({ children, onClick, busy, disabled = false, describedBy, inverse = false }: { children: ReactNode; onClick: () => void; busy: boolean; disabled?: boolean; describedBy?: string; inverse?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={busy || disabled} aria-describedby={describedBy}
      className={clsx('inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold disabled:opacity-50', inverse ? 'bg-surface text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white' : 'btn-aurora')}>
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

/** The first load of a project failed. This is not "project not found": the server may be down or the session over. */
export function ProjectLoadError({ message, onRetry }: { message?: string; onRetry: () => void }) {
  return (
    <div role="alert" className="mx-auto flex h-full max-w-md flex-col items-center justify-center px-4 text-center">
      <AlertTriangle aria-hidden size={32} className="text-bad" />
      <h1 className="mt-4 font-display text-2xl text-ink">Couldn't load this project</h1>
      {message && <p className="mt-2 text-sm text-ink-soft">{message}</p>}
      <p className="mt-1 text-sm text-ink-soft">Your data is not lost. Check your connection and try again.</p>
      <button type="button" onClick={onRetry} className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold">Try again</button>
    </div>
  )
}

/** Seconds since `active` became true; 0 while idle. */
function useElapsed(active: boolean) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!active) { setSeconds(0); return }
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [active])
  return seconds
}

/** Says why buttons are disabled while the AI works, and for how long it has been going. */
export function BusyNotice({ active, what = 'The AI is working', after = 0 }: { active: boolean; what?: string; after?: number }) {
  const seconds = useElapsed(active)
  if (!active || seconds < after) return null
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <p role="status" className="mb-3 rounded-lg border border-brand/20 bg-brand-soft px-3 py-2 text-sm text-brand">
      <Loader2 aria-hidden size={14} className="mr-1.5 inline animate-spin align-[-2px]" />
      {what} <span className="tabular">({clock})</span>. Steps like finding or verifying gaps can take a few minutes. Buttons are disabled until it finishes, and results update on their own. Please don't send the same request again.
    </p>
  )
}
