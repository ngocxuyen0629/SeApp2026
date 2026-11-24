import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import { MessageSquare } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { DOCK_TABS } from './dockLayout'

export const DOCK_LABELS: Record<ResultsTab, string> = { profile: 'Understand', papers: 'Papers', matrix: 'Compare', gaps: 'Gaps', directions: 'Directions', activity: 'Activity' }

type View = ResultsTab | 'chat'

export interface WorkspaceDockHandle { open: (tab: ResultsTab, focusContent?: boolean) => void; showChat: () => void }

/**
 * One row of views (Chat plus the research tools) and exactly one of them on screen: picking a tool shows that tool
 * on its own, not beside the conversation. Every view that has been opened stays mounted but hidden, so the chat
 * keeps its draft, its pending turn and its scroll position while another view is showing.
 */
export function WorkspaceDock({ ref, requested, onNavigate, onActiveTool, renderTool, toolbar, children }: {
  ref?: Ref<WorkspaceDockHandle>
  requested: string
  onNavigate: (tab: ResultsTab | 'chat') => void
  onActiveTool?: (tab: ResultsTab | null) => void
  renderTool: (tab: ResultsTab) => ReactNode; toolbar?: ReactNode; children: ReactNode
}) {
  const asView = (value: string): View => DOCK_TABS.find((t) => t === value) ?? 'chat'
  const [view, setView] = useState<View>(() => asView(requested))
  const [visited, setVisited] = useState<ResultsTab[]>(() => (asView(requested) === 'chat' ? [] : [asView(requested) as ResultsTab]))
  const requestedRef = useRef(requested)
  const focusRequest = useRef<ResultsTab | null>(null)

  useEffect(() => { onActiveTool?.(view === 'chat' ? null : view) }, [view, onActiveTool])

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

  function show(next: View, focusContent = false) {
    if (next !== 'chat') {
      if (focusContent) focusRequest.current = next
      setVisited((old) => (old.includes(next) ? old : [...old, next]))
    }
    setView(next)
  }
  useImperativeHandle(ref, () => ({ open: (tab, focusContent) => show(tab, focusContent), showChat: () => show('chat') }))

  const pick = (next: View) => { show(next); onNavigate(next) }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="workspace-toolbar mx-3 mb-3 flex shrink-0 flex-wrap items-center gap-1 rounded-xl border border-line bg-surface p-1 lg:mx-5">
      <nav aria-label="Project views" className="flex min-w-0 flex-1 basis-full items-center overflow-x-auto md:basis-0">
        <button type="button" aria-pressed={view === 'chat'} onClick={() => pick('chat')} className="dock-launcher"><MessageSquare aria-hidden size={15} />Chat</button>
        {DOCK_TABS.map((tab) => <button key={tab} type="button" aria-label={`Open ${DOCK_LABELS[tab]}`} aria-pressed={view === tab} className="dock-launcher" onClick={() => pick(tab)}>{DOCK_LABELS[tab]}</button>)}
      </nav>
      <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">{toolbar}</div>
    </div>
    <div className="workspace-dock">
      <section aria-label="Chat" hidden={view !== 'chat'} className="dock-chat min-h-0 min-w-0 overflow-hidden rounded-xl border border-line bg-surface">{children}</section>
      {visited.map((tab) => <div key={tab} id={`dock-panel-${tab}`} hidden={view !== tab} tabIndex={-1} className="dock-panel">
        {renderTool(tab)}
      </div>)}
    </div>
  </div>
}
