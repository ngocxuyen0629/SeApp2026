import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Loader2 } from 'lucide-react'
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

  return (
    <section aria-label="Research journey" className="relative z-20 mx-3 mb-2.5 shrink-0 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1 lg:mx-5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <details ref={progress} className="group min-w-0 flex-1 basis-64">
          <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded text-xs [&::-webkit-details-marker]:hidden">
            <span className="flex min-w-0 items-center gap-2 text-white" aria-live="polite">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-peach" />
              {completed === journey.steps.length ? 'Research complete' : current ? `Current: ${stageLabel(current.id)}` : 'Research progress'}
            </span>
            <span className="tabular text-white/65" aria-label={`${journey.percent} percent complete`}>{completed}/{journey.steps.length} steps done</span>
            <span className="ml-auto inline-flex items-center gap-1 whitespace-nowrap text-peach">View progress <ChevronDown aria-hidden size={13} className="transition-transform group-open:rotate-180" /></span>
          </summary>
          <div className="scroll-dark absolute right-0 top-full z-30 mt-2 max-h-[60dvh] w-full max-w-3xl overflow-y-auto rounded-xl border border-white/15 bg-night p-4 shadow-xl">
            <div className="scroll-dark overflow-x-auto" role="region" aria-label="Journey steps" tabIndex={0}>
              <div className="min-w-[30rem] p-2">
                <StageStepper items={journey.steps.map((s) => ({ id: s.id, label: stageLabel(s.id), status: s.status }))}
                  currentId={journey.current} compact
                  onSelect={onNavigate ? (id) => { const t = STEP_TAB[id]; if (t) { onNavigate(t); closeProgress() } } : undefined} />
              </div>
            </div>
            <p className="mt-2 text-xs text-white/70">{completed === journey.steps.length ? 'All research steps are complete.' : current ? STEP_HINT[current.id] : journey.hint}</p>
          </div>
        </details>
        {canFinish && (
          <button type="button" onClick={finish} disabled={busy}
            className="btn-aurora inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-night disabled:opacity-50">
            {busy ? <Loader2 aria-hidden size={13} className="animate-spin" /> : <Check aria-hidden size={13} strokeWidth={3} />}
            Mark “{stageLabel(current!.id)}” done
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-1 pb-1 text-xs text-rose-200">{error}</p>}
    </section>
  )
}
