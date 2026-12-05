import clsx from 'clsx'
import { Check } from 'lucide-react'
import type { StageId, StageStatus } from '@/types'
import { STAGE_STATUS } from '@/lib/labels'

export interface StepperItem { id: StageId; label: string; status: StageStatus; locked?: boolean; /** A short fact about the step, e.g. "24 papers". */ note?: string }

/** The status word shown under a step: the same words as the stage status badges. */
const WORD = (s: StageStatus) => STAGE_STATUS[s].label

/**
 * The research journey as numbered steps joined by a line. `tone="dark"` (default) sits on the night backdrop of the
 * project page; `tone="light"` sits on the white cards of the dashboard.
 * With `onSelect`, a step becomes a button that jumps to the matching part of the project.
 */
export function StageStepper({ items, currentId, onSelect, label = 'Research journey', compact = false, tone = 'dark' }: {
  items: StepperItem[]; currentId?: StageId; onSelect?: (id: StageId) => void; label?: string; compact?: boolean; tone?: 'dark' | 'light'
}) {
  const light = tone === 'light'
  return (
    <ol aria-label={label} className="flex items-start">
      {items.map((s, i) => {
        const done = s.status === 'completed'
        const active = s.id === currentId && !done
        const prevDone = i > 0 && items[i - 1].status === 'completed'
        const circle = (
          <span aria-hidden className={clsx(
            'relative z-10 flex items-center justify-center rounded-full border text-xs font-semibold transition-[background-color,border-color,box-shadow,transform] duration-300',
            compact ? 'size-7' : 'size-8',
            light ? [
              done && 'border-ok bg-surface text-ok',
              active && 'step-pulse border-brand bg-brand text-white',
              !done && !active && 'border-line-strong bg-surface text-ink-faint',
            ] : [
              done && 'border-peach bg-peach text-night',
              active && 'border-peach bg-night text-peach shadow-[0_0_0_4px_rgb(255_196_164/0.18)]',
              !done && !active && 'border-white/25 bg-night text-white/50',
            ],
            onSelect && 'group-hover:scale-110')}>
            {done ? <Check size={15} strokeWidth={3} /> : i + 1}
          </span>
        )
        const text = (
          <span aria-hidden className={clsx('block text-center', compact ? 'mt-1.5' : 'mt-2')}>
            <span className={clsx('block text-[0.8rem] font-medium leading-tight',
              light ? (done || active ? 'text-ink' : 'text-ink-soft') : (done || active ? 'text-white' : 'text-white/60'))}>{s.label}</span>
            <span className={clsx('mt-0.5 block font-mono text-[0.62rem] uppercase tracking-[0.06em]',
              light ? (done ? 'text-ok' : active ? 'text-brand' : 'text-ink-faint') : (done ? 'text-emerald-300' : active ? 'text-peach' : 'text-white/35'))}>
              {WORD(s.status)}
            </span>
            {s.note && <span className={clsx('mt-0.5 block text-[0.68rem]', light ? 'text-ink-faint' : 'text-white/45')}>{s.note}</span>}
          </span>
        )
        // Read once per step: "Find papers, done" or "Find papers, in progress, current step, 3 papers".
        const spoken = [s.label, WORD(s.status).toLowerCase(), active && 'current step', s.note].filter(Boolean).join(', ')
        return (
          <li key={s.id} aria-current={active ? 'step' : undefined} className="relative flex min-w-[4.75rem] flex-1 flex-col items-center">
            {i > 0 && <span aria-hidden className={clsx('absolute right-1/2 h-px w-full transition-colors duration-500', compact ? 'top-3.5' : 'top-4',
              prevDone ? (light ? 'bg-ok/60' : 'bg-peach/70') : (light ? 'bg-line-strong' : 'bg-white/15'))} />}
            {onSelect ? (
              <button type="button" onClick={() => onSelect(s.id)} aria-label={spoken}
                className="group relative z-10 flex flex-col items-center rounded-lg px-1 pb-1 outline-offset-2">
                {circle}{text}
              </button>
            ) : (
              <div className="relative z-10 flex flex-col items-center px-1 pb-1">
                {circle}{text}
                <span className="sr-only">{spoken}</span>
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
