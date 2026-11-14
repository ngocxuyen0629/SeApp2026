import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Lock, Loader2 } from 'lucide-react'
import clsx from 'clsx'
import { advanceStage, describeError, type ResultsTab } from '@/api/client'
import { StageStepper } from '@/components/StageStepper'
import { STAGES } from '@/lib/labels'
import { stageLabel } from '@/lib/progress'
import { useProject } from '@/store/project'
import type { StageId } from '@/types'

/** What to do next at each step. The server decides whether a step is done; this only says how to get there. */
export const STEP_HINT: Record<StageId, string> = {
  idea: 'Describe your idea to begin.',
  clarify: 'Answer the questions, then confirm your problem profile.',
  literature: 'Find papers and include at least one you want to use.',
  understand: 'Compare the included papers to see what each one reports.',
  gaps: 'Ask me to look for research gaps in the compared papers.',
  validate: 'Check the evidence behind each gap and say whether it holds up.',
  direction: 'Choose the research direction you want to pursue.',
}

const STAGE_TITLE: Partial<Record<StageId, string>> = {
  clarify: 'Clarify the problem & set up the profile',
  literature: 'Find the literature',
  understand: 'Understand & compare the papers',
  gaps: 'Discover research gaps',
  validate: 'Check the evidence behind each gap',
  direction: 'Choose a research direction',
}
const STATUS_WORD = { completed: 'Done', in_progress: 'In progress', needs_review: 'Needs review', not_started: 'Waiting' } as const

/** Where each step is worked on, so a click on a step takes you there. */
const STEP_TAB: Partial<Record<StageId, ResultsTab>> = {
  clarify: 'profile', literature: 'papers', understand: 'matrix', gaps: 'gaps', validate: 'gaps', direction: 'directions',
}

/**
 * Where the project stands on the research journey. A step is finished by what has actually been done (the server
 * checks), not by pressing continue: when the conditions are not met the button is replaced by what to do next.
 */
export function JourneyBar({ onNavigate }: { onNavigate?: (tab: ResultsTab) => void }) {
  const { bundle, refresh } = useProject()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const progress = useRef<HTMLDetailsElement>(null)
  const closeProgress = () => {
    if (!progress.current?.open) return
    progress.current.open = false
    progress.current.querySelector('summary')?.focus()
  }
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (progress.current && !progress.current.contains(event.target as Node)) progress.current.open = false
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && progress.current?.open) {
        event.preventDefault()
        closeProgress()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  const journey = bundle?.journey
  if (!bundle || !journey) return null

  const current = journey.steps.find((s) => s.id === journey.current)
  const canFinish = !!current && current.status === 'in_progress' && current.canComplete
  const completed = journey.steps.filter((s) => s.status === 'completed').length

  const finish = async () => {
    if (!current) return
    setBusy(true)
    setError(null)
    try {
      await advanceStage(bundle.project.id, current.id)
      await refresh()
    } catch (e) {
      setError(describeError(e))
    } finally {
      setBusy(false)
    }
  }

  const stageNo = Math.max(1, journey.steps.findIndex((s) => s.id === journey.current) + 1)
  const allDone = completed === journey.steps.length

  return (
    <div className="mx-3 mb-3 shrink-0 space-y-2.5 lg:mx-5">
      <div className="rounded-xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgb(23_26_51/0.04)] lg:p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-80">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-sans text-xl font-semibold leading-snug tracking-normal text-ink lg:text-2xl">
                {allDone ? 'Research journey complete' : (current && STAGE_TITLE[current.id]) ?? 'Research journey'}
              </h2>
              {!allDone && <span className="rounded-md bg-brand-soft px-2 py-0.5 font-mono text-[0.7rem] text-brand">Stage {stageNo}/{journey.steps.length}</span>}
            </div>
            <p className="mt-1.5 max-w-3xl text-sm text-ink-soft">{allDone ? 'Every step is done.' : current ? STAGES.find((x) => x.id === current.id)?.hint : journey.hint}</p>
          </div>
          <div className="shrink-0 rounded-lg border border-line bg-brand-soft px-4 py-2 text-right">
            <p className="text-xs text-ink-soft">Completion</p>
            <p className="tabular font-display text-3xl leading-none text-brand">{journey.percent}%</p>
          </div>
        </div>
        <ol aria-label="Pipeline steps" className="mt-4 flex gap-2.5 overflow-x-auto border-t border-line pt-4">
          {journey.steps.map((st, i) => {
            const done = st.status === 'completed'
            const active = st.id === journey.current && !done
            const tab = STEP_TAB[st.id]
            const body = (
              <>
                <span aria-hidden className={clsx('flex size-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold',
                  done ? 'bg-ok text-white' : active ? 'bg-brand text-white' : 'bg-sunken text-ink-faint')}>
                  {done ? <Check size={16} strokeWidth={3} /> : !st.unlocked ? <Lock size={14} /> : i + 1}
                </span>
                <span className="min-w-0 text-left">
                  <span className={clsx('block truncate text-[0.8rem] font-semibold', done ? 'text-ok' : active ? 'text-ink' : 'text-ink-soft')}>Step {i + 1}: {stageLabel(st.id)}</span>
                  <span className="block truncate text-xs text-ink-faint">{STATUS_WORD[st.status]}</span>
                </span>
              </>
            )
            const cls = clsx('flex min-w-[11.5rem] flex-1 items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
              active ? 'border-brand bg-brand-soft shadow-[inset_3px_0_0_var(--color-brand)]' : done ? 'border-line bg-surface' : 'border-dashed border-line-strong bg-canvas')
            return (
              <li key={st.id} aria-current={active ? 'step' : undefined} className="flex flex-1">
                {onNavigate && tab ? (
                  <button type="button" onClick={() => onNavigate(tab)} aria-label={`Open ${stageLabel(st.id)}`} className={clsx(cls, 'w-full hover:border-brand/50')}>{body}</button>
                ) : <div className={clsx(cls, 'w-full')}>{body}</div>}
              </li>
            )
          })}
        </ol>
      </div>
    <section aria-label="Research journey" className="relative z-20 rounded-lg border border-line bg-surface px-3 py-1">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <details ref={progress} className="group min-w-0 flex-1 basis-64">
          <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded text-xs [&::-webkit-details-marker]:hidden">
            <span className="flex min-w-0 items-center gap-2 text-ink" aria-live="polite">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-brand" />
              {completed === journey.steps.length ? 'Research complete' : current ? `Current: ${stageLabel(current.id)}` : 'Research progress'}
            </span>
            <span className="tabular text-ink-soft" aria-label={`${journey.percent} percent complete`}>{completed}/{journey.steps.length} steps done</span>
            <span className="ml-auto inline-flex items-center gap-1 whitespace-nowrap text-brand">View progress <ChevronDown aria-hidden size={13} className="transition-transform group-open:rotate-180" /></span>
          </summary>
          <div className="absolute right-0 top-full z-30 mt-2 max-h-[60dvh] w-full max-w-3xl overflow-y-auto rounded-xl border border-line bg-surface p-4 shadow-pop">
            <div className="overflow-x-auto" role="region" aria-label="Journey steps" tabIndex={0}>
              <div className="min-w-[30rem] p-2">
                <StageStepper items={journey.steps.map((s) => ({ id: s.id, label: stageLabel(s.id), status: s.status }))}
                  currentId={journey.current} compact
                  onSelect={onNavigate ? (id) => { const t = STEP_TAB[id]; if (t) { onNavigate(t); closeProgress() } } : undefined} />
              </div>
            </div>
            <p className="mt-2 text-xs text-ink-soft">{completed === journey.steps.length ? 'All research steps are complete.' : current ? STEP_HINT[current.id] : journey.hint}</p>
          </div>
        </details>
        {canFinish && (
          <button type="button" onClick={finish} disabled={busy}
            className="btn-aurora inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold disabled:opacity-50">
            {busy ? <Loader2 aria-hidden size={13} className="animate-spin" /> : <Check aria-hidden size={13} strokeWidth={3} />}
            Mark “{stageLabel(current!.id)}” done
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-1 pb-1 text-xs text-bad">{error}</p>}
    </section>
    </div>
  )
}
