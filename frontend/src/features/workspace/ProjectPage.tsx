import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import clsx from 'clsx'
import { FolderOpen } from 'lucide-react'
import { ProjectProvider, useProject } from '@/store/project'
import type { ResultsTab } from '@/api/client'
import { ChatPanel } from './ChatPanel'
import { JourneyBar } from './JourneyBar'
import { ResultsPanel } from './ResultsPanel'

export function ProjectPage() {
  const { projectId = '' } = useParams()
  return (
    <ProjectProvider projectId={projectId}>
      <Frame />
    </ProjectProvider>
  )
}

/** Chat on the dark left, a light "sheet" of findings on the right. On small screens they share one column. */
function Frame() {
  const { status, bundle, sendMessage } = useProject()
  const [tab, setTab] = useState<ResultsTab>('papers')
  const [view, setView] = useState<'chat' | 'results'>('chat')
  // On a large screen the results can take the whole width (the matrix and the gap list then show details beside them)
  const [wide, setWide] = useState(false)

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

  const send = async (text: string) => {
    const next = await sendMessage(text)
    if (next) { setTab(next); setView('results') }
  }
  const resultCount = bundle.papers.length + bundle.gaps.length + bundle.directions.length

  return (
    <div className="flex h-full flex-col">
      <JourneyBar onNavigate={(t) => { setTab(t); setView('results') }} />
      <div className={clsx('flex min-h-0 flex-1 flex-col lg:grid lg:grid-rows-[minmax(0,1fr)]',
        wide ? 'lg:grid-cols-[minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]')}>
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
      <section aria-label="Chat" className={clsx('min-h-0 flex-1', view !== 'chat' && 'hidden lg:block', wide && 'lg:hidden')}>
        <ChatPanel title={bundle.project.title} onSend={send} />
      </section>
      <section aria-label="Results"
        className={clsx('on-light min-h-0 flex-1 overflow-hidden bg-canvas text-ink shadow-[0_-20px_60px_-20px_rgb(20_24_90/0.45)] max-lg:rounded-t-3xl', wide ? 'lg:rounded-t-[2rem]' : 'lg:rounded-tl-[2rem]',
          view !== 'results' && 'hidden lg:block')}>
        <ResultsPanel tab={tab} onTab={setTab} onAsk={send} wide={wide} onToggleWide={() => setWide((w) => !w)} />
      </section>
      </div>
    </div>
  )
}
