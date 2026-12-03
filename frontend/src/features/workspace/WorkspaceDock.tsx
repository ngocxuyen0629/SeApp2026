import { Fragment, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import { Check, History, LayoutDashboard } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { JOURNEY } from '@/lib/progress'
import type { Journey } from '@/types'
import { DOCK_TABS, STAGE_TAB, VIEW_TABS } from './dockLayout'

export const DOCK_LABELS: Record<ResultsTab, string> = { overview: 'Overview', profile: 'Clarify', papers: 'Papers', matrix: 'Compare', gaps: 'Gaps', directions: 'Directions', evidence: 'Evidence', activity: 'Activity' }

/** The view shown when the address names none: Overview, where the project stands and what to do next. */
export const DEFAULT_VIEW: ResultsTab = 'overview'

export type TabStatus = 'done' | 'current' | null

/** Whether each journey step worked on in this tab is completed (Gaps holds two: Find gaps, Validate gaps). */
function tabSteps(journey: Journey | null | undefined, tab: ResultsTab): boolean[] {
  return (journey?.steps ?? []).filter((s) => JOURNEY.includes(s.id) && STAGE_TAB[s.id] === tab).map((s) => s.status === 'completed')
}

/**
 * A step tab's journey status: done when every step worked on there is completed (Gaps holds both Find gaps and
 * Validate gaps), current when the server's current step is worked on there.
 */
export function tabStatus(journey: Journey | null | undefined, tab: ResultsTab): TabStatus {
  if (!journey?.steps.length) return null
  const steps = journey.steps.filter((s) => JOURNEY.includes(s.id) && STAGE_TAB[s.id] === tab)
  if (!steps.length) return null
  if (steps.every((s) => s.status === 'completed')) return 'done'
  return STAGE_TAB[journey.current] === tab ? 'current' : null
}
const STATUS_TEXT: Record<'done' | 'current', string> = { done: 'done', current: 'current step' }

/**
 * The current step's mark: a small ring, one arc per step held in the tab, done arcs solid and the rest faint. A ring
 * (not a dot) so it reads as progress rather than "something new"; done tabs keep their check mark.
 */
function StepRing({ steps }: { steps: boolean[] }) {
  const r = 4.5
  const at = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180
    return `${(6 + r * Math.cos(rad)).toFixed(2)} ${(6 + r * Math.sin(rad)).toFixed(2)}`
  }
  const span = 360 / steps.length
  const gap = steps.length > 1 ? 24 : 0
  return (
    <svg aria-hidden viewBox="0 0 12 12" width={12} height={12} className="dock-mark-current" fill="none" stroke="currentColor" strokeWidth={2}>
      {steps.length === 1
        ? <circle cx={6} cy={6} r={r} opacity={steps[0] ? 1 : 0.45} />
        : steps.map((done, i) => (
          <path key={i} d={`M ${at(i * span + gap / 2)} A ${r} ${r} 0 0 1 ${at((i + 1) * span - gap / 2)}`} opacity={done ? 1 : 0.35} />
        ))}
    </svg>
  )
}

export interface WorkspaceDockHandle { open: (tab: ResultsTab, focusContent?: boolean) => void }

/**
 * The research steps' views in one row, Activity apart at the end of the toolbar, and exactly one view on screen. Every view that has been opened stays mounted but
 * hidden, so Clarify keeps its chat draft, pending turn and scroll position while another view is showing.
 */
export function WorkspaceDock({ ref, requested, onNavigate, onActiveTool, renderTool, toolbar, journey }: {
  ref?: Ref<WorkspaceDockHandle>
  /** The server's journey; when given, each step tab shows whether it is done or the current step. */
  journey?: Journey | null
  requested: string
  onNavigate: (tab: ResultsTab) => void
  onActiveTool?: (tab: ResultsTab) => void
  renderTool: (tab: ResultsTab) => ReactNode; toolbar?: ReactNode
}) {
  const asView = (value: string): ResultsTab => DOCK_TABS.find((t) => t === value) ?? DEFAULT_VIEW
  const [view, setView] = useState<ResultsTab>(() => asView(requested))
  const [visited, setVisited] = useState<ResultsTab[]>(() => [asView(requested)])
  const requestedRef = useRef(requested)
  const focusRequest = useRef<ResultsTab | null>(null)

  useEffect(() => { onActiveTool?.(view) }, [view, onActiveTool])

  useEffect(() => {
    // The address (?tab=) changed from outside, for example a sidebar link.
    if (requestedRef.current === requested) return
    requestedRef.current = requested
    show(asView(requested))
  }, [requested])

  useEffect(() => {
    const tab = focusRequest.current
    if (!tab || view !== tab || !visited.includes(tab)) return
    focusRequest.current = null
    const panel = document.getElementById(`dock-panel-${tab}`)
    const target = panel?.querySelector<HTMLElement>('[data-dock-focus]') ?? panel
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'start' })
  }, [view, visited])

  function show(next: ResultsTab, focusContent = false) {
    if (focusContent) focusRequest.current = next
    setVisited((old) => (old.includes(next) ? old : [...old, next]))
    setView(next)
  }
  useImperativeHandle(ref, () => ({ open: (tab, focusContent) => show(tab, focusContent) }))

  const pick = (next: ResultsTab) => { show(next); onNavigate(next) }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="workspace-toolbar mx-3 mb-3 flex shrink-0 flex-wrap items-center gap-1 rounded-xl border border-line bg-surface p-1 lg:mx-5">
      <nav aria-label="Project views" className="dock-steps flex min-w-0 flex-1 basis-full items-center overflow-x-auto md:basis-0">
        {VIEW_TABS.map((tab) => {
          const status = tabStatus(journey, tab)
          const steps = status === 'current' ? tabSteps(journey, tab) : []
          const partly = steps.length > 1 ? `, ${steps.filter(Boolean).length} of ${steps.length} steps done` : ''
          // A thin divider sets Overview and Evidence apart from the five step tabs.
          return <Fragment key={tab}>
            {tab === 'evidence' && <span aria-hidden className="dock-divider" />}
            <button type="button" aria-label={`Open ${DOCK_LABELS[tab]}${status ? `, ${STATUS_TEXT[status]}${partly}` : ''}`}
              aria-pressed={view === tab} data-status={status ?? undefined} className="dock-launcher" onClick={() => pick(tab)}>
              {tab === 'overview' && <LayoutDashboard aria-hidden size={15} />}
              {DOCK_LABELS[tab]}
              {status === 'done' && <Check aria-hidden size={13} strokeWidth={3} className="dock-mark-done" />}
              {status === 'current' && <StepRing steps={steps} />}
            </button>
            {tab === 'overview' && <span aria-hidden className="dock-divider" />}
          </Fragment>
        })}
      </nav>
      <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
        {toolbar}
        <button type="button" aria-label={`Open ${DOCK_LABELS.activity}`} aria-pressed={view === 'activity'}
          className="dock-launcher dock-activity" onClick={() => pick('activity')}>
          <History aria-hidden size={14} />{DOCK_LABELS.activity}
        </button>
      </div>
    </div>
    <div className="workspace-dock">
      {visited.map((tab) => <div key={tab} id={`dock-panel-${tab}`} hidden={view !== tab} tabIndex={-1}
        className={tab === 'profile' ? 'dock-panel dock-panel-split' : 'dock-panel'}>
        {renderTool(tab)}
      </div>)}
    </div>
  </div>
}

