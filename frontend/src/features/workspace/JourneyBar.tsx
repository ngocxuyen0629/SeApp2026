import { useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { advanceStage, describeError, type ResultsTab } from '@/api/client'
import { StageStepper } from '@/components/StageStepper'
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
    <section aria-label="Research journey" className="mx-3 mb-2.5 shrink-0 rounded-2xl border border-white/10 bg-white/[0.04] px-3 pb-2 pt-2.5 lg:mx-5">
      <div className="flex items-start gap-3">
        <div className="scroll-dark min-w-0 flex-1 overflow-x-auto">
          <div className="min-w-[30rem]">
            <StageStepper items={journey.steps.map((s) => ({ id: s.id, label: stageLabel(s.id), status: s.status }))}
              currentId={journey.current} compact
              onSelect={onNavigate ? (id) => { const t = STEP_TAB[id]; if (t) onNavigate(t) } : undefined} />
          </div>
        </div>
        <div className="tabular shrink-0 pt-1 text-right max-sm:hidden" aria-label={`${journey.percent} percent complete`}>
          <p className="font-display text-xl leading-none text-white">{journey.percent}<span className="text-sm text-white/50">%</span></p>
          <p className="mt-1 font-mono text-[0.6rem] uppercase tracking-[0.08em] text-white/40">Complete</p>
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-white/10 pt-1.5 text-xs">
        <p className="min-w-0 flex-1 text-[0.8rem] text-white/70" aria-live="polite">
          {error ?? (canFinish ? 'This step looks done. Mark it when you are ready to move on.' : current ? STEP_HINT[current.id] : journey.hint)}
        </p>
        {canFinish && (
          <button type="button" onClick={finish} disabled={busy}
            className="btn-aurora inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-night disabled:opacity-50">
            {busy ? <Loader2 aria-hidden size={13} className="animate-spin" /> : <Check aria-hidden size={13} strokeWidth={3} />}
            Mark “{stageLabel(current!.id)}” done
          </button>
        )}
      </div>
    </section>
  )
}
