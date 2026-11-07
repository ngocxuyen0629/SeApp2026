import { useState } from 'react'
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
export function JourneyBar({ onNavigate, collapsed = false, onToggle }: { onNavigate?: (tab: ResultsTab) => void; collapsed?: boolean; onToggle?: () => void }) {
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

  const index = current ? journey.steps.findIndex((s) => s.id === current.id) + 1 : 0
  const finishButton = canFinish && (
    <button type="button" onClick={finish} disabled={busy}
      className="btn-aurora inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-white disabled:opacity-50">
      {busy ? <Loader2 aria-hidden size={13} className="animate-spin" /> : <Check aria-hidden size={13} strokeWidth={3} />}
      Mark “{stageLabel(current!.id)}” done
    </button>
  )

  return (
    <section aria-label="Research journey" className="mx-3 mb-2.5 shrink-0 rounded-2xl border border-line bg-surface px-3 py-2 shadow-sm lg:mx-5">
      {collapsed && current ? (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 truncate text-sm text-ink" aria-live="polite">
            <span className="font-mono text-[0.68rem] uppercase tracking-[0.08em] text-brand">Step {index} of {journey.steps.length}</span>
            <span className="mx-2 font-medium">{stageLabel(current.id)}</span>
            <span className="text-ink-soft max-md:hidden">{error ?? (canFinish ? 'This step looks done.' : STEP_HINT[current.id])}</span>
          </p>
          <span aria-hidden className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-sunken sm:block"><span className="bar-fill block h-full rounded-full" style={{ width: `${journey.percent}%` }} /></span>
          <span className="tabular text-grad font-display text-lg leading-none" aria-label={`${journey.percent} percent complete`}>{journey.percent}%</span>
          {finishButton}
          {onToggle && <ToggleButton collapsed onToggle={onToggle} />}
        </div>
      ) : (
        <>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1 overflow-x-auto">
              <div className="min-w-[30rem]">
                <StageStepper items={journey.steps.map((s) => ({ id: s.id, label: stageLabel(s.id), status: s.status }))}
                  currentId={journey.current} compact tone="light"
                  onSelect={onNavigate ? (id) => { const t = STEP_TAB[id]; if (t) onNavigate(t) } : undefined} />
              </div>
            </div>
            <div className="tabular shrink-0 pt-1 text-right max-sm:hidden" aria-label={`${journey.percent} percent complete`}>
              <p className="text-grad font-display text-2xl leading-none">{journey.percent}<span className="text-sm">%</span></p>
              <p className="mt-1 font-mono text-[0.6rem] uppercase tracking-[0.08em] text-ink-faint">Complete</p>
            </div>
            {onToggle && <ToggleButton collapsed={false} onToggle={onToggle} />}
          </div>
          <span aria-hidden className="mt-1 block h-1 overflow-hidden rounded-full bg-sunken"><span className="bar-fill block h-full rounded-full transition-[width] duration-700" style={{ width: `${journey.percent}%` }} /></span>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-1.5 text-xs">
            <p className="min-w-0 flex-1 text-[0.8rem] text-ink-soft" aria-live="polite">
              {error ?? (canFinish ? 'This step looks done. Mark it when you are ready to move on.' : current ? STEP_HINT[current.id] : journey.hint)}
            </p>
            {finishButton}
          </div>
        </>
      )}
    </section>
  )
}

function ToggleButton({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-expanded={!collapsed} aria-label={collapsed ? 'Show all steps' : 'Hide steps'} title={collapsed ? 'Show all steps' : 'Hide steps'}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sunken hover:text-ink">
      <ChevronDown aria-hidden size={16} className={collapsed ? '' : 'rotate-180'} />
    </button>
  )
}
