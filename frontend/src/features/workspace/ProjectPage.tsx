import { useEffect, useMemo, useState } from 'react'
import { Link, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowRight, FolderOpen, PanelRightOpen } from 'lucide-react'
import { ProjectProvider, useProject } from '@/store/project'
import type { ResultsTab } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { ChatPanel } from './ChatPanel'
import { JourneyBar } from './JourneyBar'
import { ProjectHeader } from './ProjectHeader'
import { ResultsPanel, TABS, countsOf } from './ResultsPanel'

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
  // Small screens switch between the chat and the results; large screens show the chat alone until the results are asked for
  const [view, setView] = useState<'chat' | 'results'>('chat')
  const [showResults, setShowResults] = useState(false)
  // With the results open they can take the whole width (the matrix and the gap list then show details beside them)
  const [wide, setWide] = useState(false)
  const [stepsHidden, setStepsHidden] = useState(true)
  // What the AI just produced, offered as one click instead of opening the panel uninvited
  const [fresh, setFresh] = useState<ResultsTab | null>(null)
  const openResults = (t?: ResultsTab) => { if (t) setTab(t); setView('results'); setShowResults(true); setFresh(null) }

  const setTab = useMemo(() => (t: ResultsTab) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', t); return n }, { replace: true }), [setParams])

  // Offer this project's sections in the sidebar while the page is open
  const counts = bundle ? countsOf(bundle) : null
  const title = bundle?.project.title
  const setProjectNav = outlet?.setProjectNav
  useEffect(() => {
    if (!setProjectNav || !counts || !title) return
    setProjectNav({
      title, current: tab,
      items: TABS.map((t) => ({ id: t.id, label: t.label, icon: t.icon, count: counts[t.id] })),
      onPick: (t) => openResults(t),
    })
    // counts is a new object each render; its numbers are what matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setProjectNav, title, tab, setTab, counts?.profile, counts?.papers, counts?.matrix, counts?.gaps, counts?.directions, counts?.activity])
  useEffect(() => () => setProjectNav?.(null), [setProjectNav])

  if (status === 'missing') {
    return (
      <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center px-4 text-center">
        <FolderOpen aria-hidden size={32} className="text-ink-faint" />
        <h1 className="mt-4 font-display text-3xl text-ink">Project not found</h1>
        <p className="mt-1 text-sm text-ink-soft">It may have been deleted, or the link is wrong.</p>
        <Link to="/projects" className="btn-aurora mt-6 inline-flex h-11 items-center rounded-lg px-6 text-sm font-semibold no-underline">
          Start a new project
        </Link>
      </div>
    )
  }
  if (!bundle) {
    return (
      <div aria-busy="true" aria-label="Loading project" className="mx-auto max-w-2xl space-y-3 p-6">
        <div className="skeleton h-6 w-1/2" /><div className="skeleton h-16" /><div className="skeleton h-16" />
      </div>
    )
  }

  const send = async (text: string) => {
    const next = await sendMessage(text)
    if (next) { setTab(next); setFresh(next); setView('results') }
  }
  const resultCount = bundle.papers.length + bundle.gaps.length + bundle.directions.length

  const freshLabel = fresh ? TABS.find((t) => t.id === fresh)?.label : null
  const open = showResults

  return (
    <div className="flex h-full flex-col pt-4">
      <ProjectHeader />
      <JourneyBar onNavigate={(t) => openResults(t)} collapsed={stepsHidden} onToggle={() => setStepsHidden((h) => !h)} />
      <div className="mx-3 mb-2 hidden shrink-0 items-center justify-end gap-2 lg:mx-5 lg:flex">
        {!open && (
          <button type="button" onClick={() => openResults()}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink transition-colors hover:border-brand hover:bg-brand-soft hover:text-brand">
            <PanelRightOpen aria-hidden size={15} /> Show results
            {resultCount > 0 && <span className="tabular rounded-full bg-brand-soft px-1.5 text-[0.7rem] text-brand">{resultCount}</span>}
          </button>
        )}
      </div>
      <div className={clsx('flex min-h-0 flex-1 flex-col lg:grid lg:grid-rows-[minmax(0,1fr)]',
        !open ? 'lg:grid-cols-[minmax(0,1fr)]' : wide ? 'lg:grid-cols-[minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]')}>
      <div role="tablist" aria-label="View" className="relative mx-3 mb-2 grid shrink-0 grid-cols-2 rounded-lg bg-sunken p-1 lg:hidden">
        <span aria-hidden className={clsx('absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-brand transition-transform duration-300 [transition-timing-function:var(--ease-out)]',
          view === 'results' && 'translate-x-full')} />
        {(['chat', 'results'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
            className={clsx('relative h-9 rounded-md text-sm font-medium capitalize transition-colors', view === v ? 'text-white' : 'text-ink-soft')}>
            {v}{v === 'results' && resultCount > 0 && <span className="tabular ml-1.5 text-xs opacity-70">{resultCount}</span>}
          </button>
        ))}
      </div>
      <section aria-label="Chat" className={clsx('relative flex min-h-0 flex-1 flex-col', view !== 'chat' && 'hidden lg:flex', open && wide && 'lg:hidden')}>
        {fresh && !open && (
          <div role="status" className="mx-3 mb-2 flex shrink-0 items-center gap-3 rounded-xl border border-brand/30 bg-brand-soft px-4 py-2.5 text-sm text-ink lg:mx-5">
            <span className="min-w-0 flex-1">New results are ready in <strong>{freshLabel}</strong>.</span>
            <button type="button" onClick={() => openResults(fresh)} className="btn-aurora inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold">
              View {freshLabel} <ArrowRight aria-hidden size={13} />
            </button>
          </div>
        )}
        <div className={clsx('min-h-0 w-full flex-1', !open && 'mx-auto max-w-4xl')}>
          <ChatPanel onSend={send} />
        </div>
      </section>
      <section aria-label="Results"
        className={clsx('min-h-0 flex-1 overflow-hidden border-t border-line bg-surface text-ink lg:border-t-0', !wide && 'lg:border-l',
          view === 'results' ? 'block' : 'hidden', open ? 'lg:block' : 'lg:hidden')}>
        <ResultsPanel tab={tab} onTab={setTab} onAsk={send} wide={wide} onToggleWide={() => setWide((w) => !w)} onClose={() => { setShowResults(false); setWide(false) }} />
      </section>
      </div>
    </div>
  )
}
