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
          // A thin divider sets Overview and Evidence apart from the five step tabs.
          return <Fragment key={tab}>
            {tab === 'evidence' && <span aria-hidden className="dock-divider" />}
            <button type="button" aria-label={`Open ${DOCK_LABELS[tab]}${status ? `, ${STATUS_TEXT[status]}` : ''}`}
              aria-pressed={view === tab} data-status={status ?? undefined} className="dock-launcher" onClick={() => pick(tab)}>
              {tab === 'overview' && <LayoutDashboard aria-hidden size={15} />}
              {DOCK_LABELS[tab]}
              {status === 'done' && <Check aria-hidden size={13} strokeWidth={3} className="dock-mark-done" />}
              {status === 'current' && <span aria-hidden className="dock-mark-current" />}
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

