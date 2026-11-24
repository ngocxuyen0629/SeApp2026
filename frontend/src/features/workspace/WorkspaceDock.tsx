import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import { MessageSquare, PanelLeftClose, X } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { DOCK_TABS, readDock } from './dockLayout'

export const DOCK_LABELS: Record<ResultsTab, string> = { profile: 'Understand', papers: 'Papers', matrix: 'Compare', gaps: 'Gaps', directions: 'Directions', activity: 'Activity' }

export interface WorkspaceDockHandle { open: (tab: ResultsTab, focusContent?: boolean) => void; showChat: () => void }
export function WorkspaceDock({ ref, projectId, requested, defaultUnderstand, onNavigate, onActiveTool, renderTool, toolbar, children }: {
  ref?: Ref<WorkspaceDockHandle>; projectId: string; requested: string; defaultUnderstand: boolean
  onNavigate: (tab: ResultsTab | 'chat') => void
  onActiveTool?: (tab: ResultsTab | null) => void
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
  const tabBar = useRef<HTMLDivElement>(null)
  const requestedRef = useRef(requested)
  const focusRequest = useRef<ResultsTab | null>(null)
  const visible = !hidden && layout.tabs.length > 0
  const mobileView = hidden || mobileTab === 'chat' ? 'chat' : 'tool'
  useEffect(() => {
    const mobile = window.matchMedia?.('(max-width: 1023px)').matches
    onActiveTool?.(visible || mobile ? layout.active : null)
  }, [visible, layout.active, onActiveTool])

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
  useEffect(() => {
    const tab = focusRequest.current
    if (!tab || !visible || layout.active !== tab || !visited.includes(tab)) return
    focusRequest.current = null
    const panel = document.getElementById(`dock-panel-${tab}`)
    const target = panel?.querySelector<HTMLElement>('[data-dock-focus]') ?? panel
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'start' })
  }, [layout, visible, visited])
  useImperativeHandle(ref, () => ({ open, showChat: () => setMobileTab('chat') }))

  function open(tab: ResultsTab, focusContent = false) {
    if (focusContent) focusRequest.current = tab
    setLayout((old) => ({ tabs: old.tabs.includes(tab) ? old.tabs : [...old.tabs, tab], active: tab }))
    setHidden(false); setMobileTab(tab)
  }
  function close(tab: ResultsTab) {
    const tabs = layout.tabs.filter((t) => t !== tab)
    const next = layout.active === tab ? tabs[Math.min(layout.tabs.indexOf(tab), tabs.length - 1)] ?? null : layout.active
    setLayout({ tabs, active: next })
    if (requested === tab) onNavigate(next ?? 'chat')
    if (next) { setMobileTab(next); document.getElementById(`dock-tab-${next}`)?.focus() }
    else { setMobileTab('chat'); chatButton.current?.focus() }
  }
  function toggle(tab: ResultsTab) {
    // The responsive layout can hide the dock while its selected tab is still open.
    if (visible && layout.active === tab && tabBar.current && getComputedStyle(tabBar.current).display !== 'none') {
      close(tab)
      return
    }
    open(tab)
    onNavigate(tab)
  }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="workspace-toolbar mx-3 mb-3 flex shrink-0 flex-wrap items-center gap-1 rounded-xl border border-line bg-surface p-1 lg:mx-5">
    <nav aria-label="Project views" data-mobile={mobileView} className="flex min-w-0 flex-1 basis-full items-center overflow-x-auto md:basis-0">
      <button ref={chatButton} type="button" aria-pressed={mobileTab === 'chat'} onClick={() => { setMobileTab('chat'); setHidden(true); onNavigate('chat') }} className="dock-launcher"><MessageSquare aria-hidden size={15} />Chat</button>
      {DOCK_TABS.map((tab) => <button key={tab} type="button" aria-label={`Open ${DOCK_LABELS[tab]}`} aria-pressed={visible && layout.active === tab} data-open={layout.tabs.includes(tab)} className="dock-launcher" onClick={() => toggle(tab)}>{DOCK_LABELS[tab]}</button>)}
    </nav>
    <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
      {toolbar}
      {layout.tabs.length > 0 && <button type="button" aria-label={hidden ? 'Show tools' : 'Hide tools'} title={hidden ? 'Show tools' : 'Hide tools'} onClick={() => { setHidden(!hidden); setMobileTab(hidden ? layout.active ?? layout.tabs[0] : 'chat') }} className="dock-launcher"><PanelLeftClose aria-hidden size={16} /></button>}
    </div>
    </div>
    <div className="workspace-dock" data-tools={visible} data-mobile={mobileView}>
      <section aria-label="Chat" className="dock-chat min-h-0 min-w-0 overflow-hidden rounded-xl border border-line bg-surface">{children}</section>
      <div ref={tabBar} className="dock-tabbar" hidden={!visible} role="tablist" aria-label="Research tools">
        {layout.tabs.map((tab, index, tabs) => <div key={tab} className="dock-tab" data-active={layout.active === tab}>
          <button type="button" role="tab" id={`dock-tab-${tab}`} aria-controls={`dock-panel-${tab}`} aria-selected={layout.active === tab} tabIndex={layout.active === tab ? 0 : -1}
            onKeyDown={(e) => {
              const offset = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
              const next = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1) : offset ? tabs[(index + offset + tabs.length) % tabs.length] : undefined
              if (next) { e.preventDefault(); open(next); onNavigate(next); document.getElementById(`dock-tab-${next}`)?.focus() }
            }} onClick={() => { open(tab); onNavigate(tab) }}>{DOCK_LABELS[tab]}</button>
          <button type="button" aria-label={`Close ${DOCK_LABELS[tab]}`} title={`Close ${DOCK_LABELS[tab]}`} onClick={() => close(tab)}><X aria-hidden size={13} /></button>
        </div>)}
      </div>
      {visited.map((tab) => <div key={tab} role="tabpanel" id={`dock-panel-${tab}`} aria-labelledby={`dock-tab-${tab}`} hidden={!visible || layout.active !== tab} tabIndex={0} className="dock-panel">
        {renderTool(tab)}
      </div>)}
    </div>
  </div>
}
