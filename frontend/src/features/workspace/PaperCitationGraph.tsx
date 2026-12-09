import { useEffect, useId, useRef, useState } from 'react'
import { Network, X } from 'lucide-react'
import { describeError, getPaperGraph, type CitationPaper } from '@/api/client'
import { PaperSimilarityGraph } from './PaperSimilarityGraph'

export type CitationRoot = Omit<CitationPaper, 'publicationPeriod'>
type GraphResult = Awaited<ReturnType<typeof getPaperGraph>>
const action = 'inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-sm font-medium text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand'

export function CitationGraphButton({ paper, onOpen }: { paper: CitationRoot; onOpen: (paper: CitationRoot) => void }) {
  return <button type="button" aria-label={`Graph for ${paper.title}`} onClick={() => onOpen(paper)}
    className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs font-medium text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand">
    <Network aria-hidden size={13} />Graph
  </button>
}

export function PaperCitationGraph({ projectId, paper, onClose }: {
  projectId: string; paper: CitationRoot | null; onClose: () => void
}) {
  const cache = useRef(new Map<string, Promise<GraphResult>>())
  if (!paper) return null

  const load = () => {
    const key = `${projectId}:${paper.id}`
    const saved = cache.current.get(key)
    if (saved) return saved
    const request = getPaperGraph(projectId, paper).catch((error) => {
      cache.current.delete(key)
      throw error
    })
    cache.current.set(key, request)
    return request
  }
  return <GraphDialog key={`${projectId}:${paper.id}`} paper={paper} load={load} onClose={onClose} />
}

function GraphDialog({ paper, load, onClose }: {
  paper: CitationRoot; load: () => Promise<GraphResult>; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  const loadRef = useRef(load)
  const [mode, setMode] = useState<'similarity' | 'citations'>('similarity')
  const [data, setData] = useState<GraphResult>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const citationsOnly = data?.similarityAvailable === false
  const activeMode = citationsOnly ? 'citations' : mode
  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])
  useEffect(() => {
    let current = true
    void loadRef.current().then(
      (result) => { if (current) setData(result) },
      (failure: unknown) => { if (current) setError(describeError(failure)) },
    )
    return () => { current = false }
  }, [attempt])

  const modeControls = (
    <div role="group" aria-label="Graph mode" className="inline-flex gap-1 rounded-lg border border-line p-0.5">
      {(['similarity', 'citations'] as const).map((view) => <button key={view} type="button"
        className={`${action} ${view === activeMode ? 'bg-brand-soft' : ''} disabled:cursor-default disabled:text-ink-faint disabled:hover:bg-transparent`}
        aria-pressed={view === activeMode} disabled={citationsOnly && view === 'similarity'}
        onClick={() => setMode(view)}>{view === 'similarity' ? 'Similarity' : 'Citations'}</button>)}
    </div>
  )

  return <dialog ref={dialog} aria-labelledby={headingId} onClose={onClose}
    className="fixed inset-0 m-auto max-h-[90dvh] w-[min(58rem,calc(100%-1rem))] max-w-none overflow-y-auto rounded-xl border border-line bg-surface p-3 text-ink shadow-pop backdrop:bg-black/45 sm:p-5">
    <div className="flex items-center gap-2">
      <h2 id={headingId} className="font-sans text-base font-semibold tracking-normal">Graph</h2>
      <button type="button" className={`${action} ml-auto`} aria-label="Close graph" onClick={() => dialog.current?.close()}>
        <X aria-hidden size={19} />
      </button>
    </div>
    <p className="break-words text-sm font-medium">{paper.title}</p>
    {citationsOnly && <p role="status" className="mt-2 text-xs text-ink-soft">Similarity data is unavailable for this paper.</p>}
    {!data && !error && <p role="status" className="mt-4 text-sm text-ink-soft">Loading the paper graph from OpenAlex…</p>}
    {error && <div className="mt-4">
      <p role="alert" className="text-sm text-bad">{error}</p>
      <button type="button" className={action} onClick={() => { setError(''); setAttempt(attempt + 1) }}>Try again</button>
    </div>}
    {data && <PaperSimilarityGraph graph={data.graph} seedId={data.seedId} mode={activeMode} modeControls={modeControls} />}
  </dialog>
}
