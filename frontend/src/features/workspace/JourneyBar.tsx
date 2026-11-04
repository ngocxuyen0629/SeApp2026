import { useState } from 'react'
import clsx from 'clsx'
import { Check, Loader2 } from 'lucide-react'
import { advanceStage, describeError } from '@/api/client'
import { STAGE_ICON } from '@/components/badges'
import { STAGES } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { JourneyStep, StageId } from '@/types'

const SHORT: Partial<Record<StageId, string>> = { literature: 'Papers', understand: 'Compare', direction: 'Directions' }
const label = (id: StageId) => SHORT[id] ?? STAGES.find((s) => s.id === id)?.label ?? id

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

const TONE: Record<JourneyStep['status'], string> = {
  completed: 'text-emerald-300',
  in_progress: 'text-peach',
  needs_review: 'text-amber-300',
  not_started: 'text-white/40',
}

/**
 * Where the project stands on the research journey. A step is finished by what has actually been done (the server
 * checks), not by pressing continue: when the conditions are not met the button is replaced by the reason.
 */
export function JourneyBar() {
  const { bundle, refresh } = useProject()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const journey = bundle?.journey
  if (!bundle || !journey) return null

  const current = journey.steps.find((s) => s.id === journey.current)
  const canFinish = !!current && current.status === 'in_progress' && current.canComplete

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

  return (
    <nav aria-label="Research journey" className="shrink-0 px-3 pb-2 lg:px-5">
      <ol className="scroll-dark flex items-center gap-1 overflow-x-auto">
        {journey.steps.map((s, i) => {
          const Icon = STAGE_ICON[s.status]
          const isCurrent = s.id === journey.current && s.status !== 'completed'
          return (
            <li key={s.id} className="flex items-center gap-1" aria-current={isCurrent ? 'step' : undefined}>
              {i > 0 && <span aria-hidden className="h-px w-3 bg-white/20 sm:w-5" />}
              <span title={s.note ?? undefined}
                className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[0.8rem] font-medium',
                  isCurrent ? 'bg-white/14 text-white ring-1 ring-white/25' : 'text-white/75', !s.unlocked && s.status === 'not_started' && 'opacity-60')}>
                <Icon aria-hidden size={13} className={TONE[s.status]} />
                {label(s.id)}
                <span className="sr-only">: {s.status.replace('_', ' ')}</span>
              </span>
            </li>
          )
        })}
        <li className="tabular ml-auto flex shrink-0 items-center gap-2 pl-3 text-xs text-white/60" aria-label={`${journey.percent} percent complete`}>
          <span aria-hidden className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-white/15 sm:block">
            <span className="line-aurora block h-full rounded-full transition-[width] duration-500" style={{ width: `${journey.percent}%` }} />
          </span>
          {journey.percent}%
        </li>
      </ol>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <p className="min-w-0 flex-1 text-[0.8rem] text-white/70" aria-live="polite">{error ?? (canFinish ? 'This step looks done. Mark it when you are ready to move on.' : current ? STEP_HINT[current.id] : journey.hint)}</p>
        {canFinish && (
          <button type="button" onClick={finish} disabled={busy}
            className="btn-aurora inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-night disabled:opacity-50">
            {busy ? <Loader2 aria-hidden size={13} className="animate-spin" /> : <Check aria-hidden size={13} strokeWidth={3} />}
            Mark “{label(current!.id)}” done
          </button>
        )}
      </div>
    </nav>
  )
}
