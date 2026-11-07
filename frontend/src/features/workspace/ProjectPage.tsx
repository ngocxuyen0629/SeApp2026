import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import clsx from 'clsx'
import { FolderOpen, PanelRightOpen } from 'lucide-react'
import { ProjectProvider, useProject } from '@/store/project'
import type { ResultsTab } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { JourneyBar } from './JourneyBar'
import { ProjectHeader } from './ProjectHeader'
import { ResultsPanel, TABS } from './ResultsPanel'

const ChatPanel = lazy(() => import('./ChatPanel').then((module) => ({ default: module.ChatPanel })))

export function ProjectPage() {
  const { projectId = '' } = useParams()
  return (
    <ProjectProvider projectId={projectId}>
      <Frame />
    </ProjectProvider>
  )
}

const TAB_IDS = new Set<string>(TABS.map((t) => t.id))

/** Chat on the dark left, a light "sheet" of findings on the right. On small screens they share one column. */
function Frame() {
  const { status, bundle, sendMessage } = useProject()
  const outlet = useOutletContext<WorkspaceContext | null>()
  // The open tab lives in the address (?tab=gaps), so the sidebar, the journey steps and a shared link all agree
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') ?? ''
  // With no tab in the address, a project still being clarified opens on its profile, any other on its papers
  const fallback: ResultsTab = bundle && bundle.project.stages.find((s) => s.id === 'clarify')?.status !== 'completed' ? 'profile' : 'papers'
  const tab: ResultsTab = TAB_IDS.has(asked) ? (asked as ResultsTab) : fallback
  const [view, setView] = useState<'chat' | 'results'>('chat')
  // On a large screen the results can take the whole width (the matrix and the gap list then show details beside them)
  const [layout, setLayout] = useState<'split' | 'chat' | 'results'>('split')
  const wide = layout === 'results'
  const [ratio, setRatio] = useState(45)
  const [splitWidth, setSplitWidth] = useState(1024)
  const split = useRef<HTMLDivElement>(null)
  const showResults = useRef<HTMLButtonElement>(null)
  const previousLayout = useRef(layout)
  const dragging = useRef(false)
  const availableWidth = Math.max(640, splitWidth) - 12
  const minimum = Math.max(25, Math.ceil(280 / availableWidth * 100))
  const maximum = Math.min(75, Math.floor((1 - 320 / availableWidth) * 100))
  const share = Math.max(minimum, Math.min(maximum, ratio))
  useEffect(() => {
    if (!split.current) return
    const observer = new ResizeObserver(([entry]) => setSplitWidth(entry.contentRect.width))
    observer.observe(split.current)
    return () => observer.disconnect()
  }, [status])
  useEffect(() => {
    if (layout === 'chat') showResults.current?.focus()
    else if (previousLayout.current === 'chat') split.current?.querySelector<HTMLButtonElement>('[aria-label="Hide results"]')?.focus()
    previousLayout.current = layout
  }, [layout])

  const setTab = useMemo(() => (t: ResultsTab) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', t); return n }, { replace: true }), [setParams])

  const title = bundle?.project.title
  const setProjectTitle = outlet?.setProjectTitle
  useEffect(() => {
    setProjectTitle?.(title ?? null)
    return () => setProjectTitle?.(null)
  }, [setProjectTitle, title])

  if (status === 'missing') {
    return (
      <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center px-4 text-center">
        <FolderOpen aria-hidden size={32} className="text-white/40" />
        <h1 className="mt-4 font-display text-3xl text-white">Project not found</h1>
        <p className="mt-1 text-sm text-white/60">It may have been deleted, or the link is wrong.</p>
        <Link to="/projects" className="btn-aurora mt-6 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold text-night no-underline">
          Start a new project
        </Link>
      </div>
    )
  }
  if (!bundle) {
    return (
      <div aria-busy="true" aria-label="Loading project" className="mx-auto max-w-2xl space-y-3 p-6">
        <div className="skeleton-dark h-6 w-1/2" /><div className="skeleton-dark h-16" /><div className="skeleton-dark h-16" />
      </div>
    )
  }

  const send = async (text: string, verificationGapId?: string) => {
    const next = await sendMessage(text, verificationGapId)
    if (next) { setTab(next); setView('results'); setLayout((current) => current === 'chat' ? 'split' : current) }
  }
  const resultCount = bundle.papers.length + bundle.gaps.length + bundle.directions.length

  return (
    <div className="flex h-full flex-col pt-1">
      <ProjectHeader />
      <JourneyBar onNavigate={(t) => { setTab(t); setView('results'); setLayout((current) => current === 'chat' ? 'split' : current) }} />
      {layout === 'chat' && <div className="mx-5 mb-2 hidden justify-end lg:flex">
        <button ref={showResults} type="button" onClick={() => setLayout('split')} aria-controls="project-results" aria-expanded={false}
          className="inline-flex h-8 items-center gap-2 rounded-full border border-white/20 px-3 text-xs text-white/85 transition-colors hover:bg-white/10">
          <PanelRightOpen aria-hidden size={15} /> Show results
        </button>
      </div>}
      <div ref={split} className={clsx('flex min-h-0 flex-1 flex-col lg:grid lg:grid-rows-[minmax(0,1fr)]',
        layout === 'split' ? 'lg:grid-cols-[minmax(0,var(--chat-share))_12px_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,1fr)]')}
        style={{ '--chat-share': `calc((100% - 12px) * ${share / 100})` } as CSSProperties}>
      <div role="tablist" aria-label="View" className="relative mx-3 mb-2 grid shrink-0 grid-cols-2 rounded-full bg-white/8 p-1 lg:hidden">
        <span aria-hidden className={clsx('line-aurora absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-full transition-transform duration-300 [transition-timing-function:var(--ease-out)]',
          view === 'results' && 'translate-x-full')} />
        {(['chat', 'results'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
            className={clsx('relative h-9 rounded-full text-sm font-medium capitalize transition-colors', view === v ? 'text-night' : 'text-white/70')}>
            {v}{v === 'results' && resultCount > 0 && <span className="tabular ml-1.5 text-xs opacity-70">{resultCount}</span>}
          </button>
        ))}
      </div>
      <section id="project-chat" aria-label="Chat" className={clsx('min-h-0 min-w-0 flex-1', view !== 'chat' && 'hidden lg:block', wide && 'lg:!hidden')}>
        <Suspense fallback={<div aria-busy="true" aria-label="Loading conversation" className="skeleton-dark mx-4 h-24" />}>
          <ChatPanel onSend={send} />
        </Suspense>
      </section>
      <div role="separator" aria-label="Chat and results width" aria-orientation="vertical" aria-controls="project-chat project-results"
        aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={share} aria-valuetext={`Chat ${share}%, results ${100 - share}%`}
        tabIndex={0} title="Drag to resize · Arrow keys to adjust · Double-click to reset"
        className={clsx('workspace-divider hidden touch-none select-none items-center justify-center self-stretch', layout === 'split' && 'lg:flex')}
        onPointerDown={(event) => { if (event.button !== 0) return; dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.focus(); event.preventDefault() }}
        onPointerMove={(event) => {
          if (!dragging.current || !split.current) return
          const rect = split.current.getBoundingClientRect()
          setRatio(Math.max(minimum, Math.min(maximum, Math.round((event.clientX - rect.left - 6) / (rect.width - 12) * 100))))
        }}
        onPointerUp={(event) => { dragging.current = false; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
        onPointerCancel={() => { dragging.current = false }} onLostPointerCapture={() => { dragging.current = false }}
        onDoubleClick={() => setRatio(45)}
        onKeyDown={(event) => {
          const next = event.key === 'ArrowLeft' ? share - 2 : event.key === 'ArrowRight' ? share + 2 : event.key === 'Home' ? minimum : event.key === 'End' ? maximum : null
          if (next === null) return
          event.preventDefault()
          setRatio(Math.max(minimum, Math.min(maximum, next)))
        }}>
        <span aria-hidden className="h-10 w-1 rounded-full bg-white/25" />
      </div>
      <section id="project-results" aria-label="Results"
        className={clsx('on-light min-h-0 min-w-0 flex-1 overflow-hidden bg-canvas text-ink shadow-[0_-20px_60px_-20px_rgb(20_24_90/0.45)] max-lg:rounded-t-3xl', wide ? 'lg:rounded-t-[2rem]' : 'lg:rounded-tl-[2rem]',
          view !== 'results' && 'hidden lg:block', layout === 'chat' && 'lg:!hidden')}>
        <ResultsPanel tab={tab} onTab={setTab} onAsk={send} wide={wide}
          onResize={layout === 'split' ? (delta) => setRatio(Math.max(minimum, Math.min(maximum, share + delta))) : undefined}
          onToggleWide={() => setLayout(wide ? 'split' : 'results')} onHide={() => setLayout('chat')} />
      </section>
      </div>
    </div>
  )
}
