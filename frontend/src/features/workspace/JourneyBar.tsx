import { useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { advanceStage, describeError, type ResultsTab } from '@/api/client'
import { stageLabel } from '@/lib/progress'
import { useProject } from '@/store/project'
import type { StageId } from '@/types'
import { STAGE_TAB } from './dockLayout'

/** What to do next at each step. The server decides whether a step is done; this only says how to get there. */
export const STEP_HINT: Record<StageId, string> = {
  idea: 'Describe your idea to begin.',
  clarify: 'Answer a few questions, then confirm your research profile.',
  literature: 'Find papers and include at least one you want to use.',
  understand: 'Compare the included papers to see what each one reports.',
  gaps: 'Look for research gaps in the compared papers.',
  validate: 'Check the evidence behind each gap and decide whether it holds up.',
  direction: 'Choose the research direction you want to pursue.',
}

/**
 * The toolbar's step action. Where the project stands lives in Overview and in the progress line under the tabs; this
 * only offers to finish the current step. A step is finished by what has actually been done (the server checks), not
 * by pressing continue: the button only appears when the server says the step can be completed.
 */
export function JourneyBar({ onNavigate }: { onNavigate?: (tab: ResultsTab) => void }) {
  const { bundle, refresh, thinking } = useProject()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const journey = bundle?.journey
  if (!bundle || !journey) return null

  const finished = journey.steps.length > 0 && journey.steps.every((s) => s.status === 'completed')
  // The server's current step; `idea` is part of Clarify.
  const currentId: StageId = journey.current === 'idea' ? 'clarify' : journey.current
  const current = finished ? undefined : journey.steps.find((s) => s.id === currentId)
  const profileStatus = bundle.profileMeta?.status
  const canFinish = !!current && current.status === 'in_progress' && current.canComplete && !thinking
    && (profileStatus === 'CLARIFIED' || (profileStatus == null && currentId !== 'clarify'))
  if (!canFinish && !error) return null

  const finish = async () => {
    if (!canFinish || !current || busy) return
    setBusy(true)
    setError(null)
    try {
      const updated = await advanceStage(bundle.project.id, current.id)
      await refresh()
      if (updated?.steps.find((step) => step.id === current.id)?.status === 'completed') {
        const done = updated.steps.every((step) => step.status === 'completed')
        onNavigate?.(done ? 'overview' : STAGE_TAB[updated.current])
      }
    } catch (e) {
      setError(describeError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Step action" className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
      {canFinish && (
        <button type="button" onClick={finish} disabled={busy}
          className="btn-aurora inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 aria-hidden size={13} className="animate-spin" /> : <Check aria-hidden size={13} strokeWidth={3} />}
          Mark “{stageLabel(current!.id)}” done
        </button>
      )}
      {error && <p role="alert" className="w-full max-w-sm break-words text-xs text-bad">{error}</p>}
    </section>
  )
}
