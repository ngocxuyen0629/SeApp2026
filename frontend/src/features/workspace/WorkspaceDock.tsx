import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import { MessageSquare, PanelLeftClose, X } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { DOCK_TABS, readDock } from './dockLayout'

export const DOCK_LABELS: Record<ResultsTab, string> = { profile: 'Understand', papers: 'Papers', matrix: 'Compare', gaps: 'Gaps', directions: 'Directions', activity: 'Activity' }

export interface WorkspaceDockHandle { open: (tab: ResultsTab) => void }
export function WorkspaceDock({ ref, projectId, requested, defaultUnderstand, onNavigate, renderTool, toolbar, children }: {
  ref?: Ref<WorkspaceDockHandle>; projectId: string; requested: string; defaultUnderstand: boolean
  onNavigate: (tab: ResultsTab | 'chat') => void
  renderTool: (tab: ResultsTab) => ReactNode; toolbar?: ReactNode; children: ReactNode
}) {
  const key = `seapp.dock.v1.${projectId}`
  const [layout, setLayout] = useState(() => {
    const saved = readDock(key)
    let firstVisit = true
    try { firstVisit = !localStorage.getItem(key) } catch { /* Storage is optional. */ }
    const tab = DOCK_TABS.find((t) => t === requested) ?? (defaultUnderstand && firstVisit ? 'profile' : undefined)
    return tab ? { tabs: saved.tabs.includes(tab) ? saved.tabs : [...saved.tabs, tab], active: tab } : saved
  })
  const [visited, setVisited] = useState<ResultsTab[]>(layout.tabs)
  const [hidden, setHidden] = useState(false)
  const [mobileTab, setMobileTab] = useState<ResultsTab | 'chat'>(() => DOCK_TABS.find((t) => t === requested) ?? 'chat')
  const chatButton = useRef<HTMLButtonElement>(null)
  const requestedRef = useRef(requested)
  const visible = !hidden && layout.tabs.length > 0

  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(layout)) } catch { /* Tabs remain usable without storage. */ }
    setVisited((old) => [...new Set([...old, ...layout.tabs])])
  }, [key, layout])
  useEffect(() => {
    if (requestedRef.current === requested) return
    requestedRef.current = requested
    const tab = DOCK_TABS.find((t) => t === requested)
    if (tab) open(tab)
  }, [requested])
  useImperativeHandle(ref, () => ({ open }))

  function open(tab: ResultsTab) {
    setLayout((old) => ({ tabs: old.tabs.includes(tab) ? old.tabs : [...old.tabs, tab], active: tab }))
    setHidden(false); setMobileTab(tab)
  }
  function close(tab: ResultsTab) {
    setLayout((old) => {
      const tabs = old.tabs.filter((t) => t !== tab)
      return { tabs, active: old.active === tab ? tabs[0] ?? null : old.active }
    })
    if (requested === tab) onNavigate('chat')
    setMobileTab('chat'); chatButton.current?.focus()
  }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="workspace-toolbar mx-3 mb-3 flex shrink-0 flex-wrap items-center gap-1 rounded-xl border border-line bg-surface p-1 lg:mx-5">
    <nav aria-label="Project views" className="flex min-w-0 flex-1 basis-full items-center overflow-x-auto md:basis-0">
      <button ref={chatButton} type="button" aria-pressed={mobileTab === 'chat'} onClick={() => { setMobileTab('chat'); setHidden(true); onNavigate('chat') }} className="dock-launcher"><MessageSquare aria-hidden size={15} />Chat</button>
      <div role="tablist" aria-label="Research tools" className="flex">
      {DOCK_TABS.map((tab, index) => <button key={tab} type="button" role="tab" id={`dock-tab-${tab}`} aria-controls={visited.includes(tab) ? `dock-panel-${tab}` : undefined} aria-label={`Open ${DOCK_LABELS[tab]}`} aria-selected={visible && layout.active === tab} tabIndex={layout.active === tab || (!layout.active && index === 0) ? 0 : -1}
        onKeyDown={(e) => {
          const offset = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
          const next = e.key === 'Home' ? DOCK_TABS[0] : e.key === 'End' ? DOCK_TABS.at(-1) : offset ? DOCK_TABS[(index + offset + DOCK_TABS.length) % DOCK_TABS.length] : undefined
          if (next) { e.preventDefault(); open(next); onNavigate(next); document.getElementById(`dock-tab-${next}`)?.focus() }
        }} onClick={() => { open(tab); onNavigate(tab) }} className="dock-launcher">{DOCK_LABELS[tab]}</button>)}
      </div>
    </nav>
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {toolbar}
      {visible && layout.active && <button type="button" aria-label={`Close ${DOCK_LABELS[layout.active]}`} title={`Close ${DOCK_LABELS[layout.active]}`} onClick={() => close(layout.active!)} className="dock-launcher"><X aria-hidden size={16} /></button>}
      {layout.tabs.length > 0 && <button type="button" aria-label={hidden ? 'Show tools' : 'Hide tools'} title={hidden ? 'Show tools' : 'Hide tools'} onClick={() => { setHidden(!hidden); setMobileTab(hidden ? layout.active ?? layout.tabs[0] : 'chat') }} className="dock-launcher"><PanelLeftClose aria-hidden size={16} /></button>}
    </div>
    </div>
    <div className="workspace-dock" data-tools={visible} data-mobile={hidden || mobileTab === 'chat' ? 'chat' : 'tool'}>
      <section aria-label="Chat" className="dock-chat min-h-0 min-w-0 overflow-hidden rounded-xl border border-line bg-surface">{children}</section>
      {visited.map((tab) => <div key={tab} role="tabpanel" id={`dock-panel-${tab}`} aria-labelledby={`dock-tab-${tab}`} hidden={!visible || layout.active !== tab} tabIndex={0} className="dock-panel">
        {renderTool(tab)}
      </div>)}
    </div>
  </div>
}
