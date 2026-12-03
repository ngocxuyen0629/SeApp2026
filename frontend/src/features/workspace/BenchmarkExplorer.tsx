import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import clsx from 'clsx'
import { describeError, discoverProfileBenchmarks, getSearchStage, linkSearchPaper, startBenchmarkPaperSearch,
  type BenchmarkChoice } from '@/api/client'
import { ApiError } from '@/api/http'
import { BenchmarkBaselinePanel } from './BenchmarkBaselinePanel'
import { CitationGraphButton, type CitationRoot } from './PaperCitationGraph'
import { pdfButton } from './PaperPdfUpload'

type Stage = Awaited<ReturnType<typeof getSearchStage>>
type Run = { id?: string; stage?: Stage; screened?: boolean; error?: string; expired?: boolean }

const choiceKey = (choice: BenchmarkChoice) => JSON.stringify([choice.scope, choice.plan.name, choice.query])

function publicLink(value?: string | null) {
  if (!value) return null
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

function benchmarkSource({ documentation, arxiv, doi }: BenchmarkChoice['plan']) {
  return publicLink(documentation) ?? (arxiv && /^(?:[a-z.\-]+\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?$/i.test(arxiv)
    ? `https://arxiv.org/abs/${arxiv}` : doi && /^10\.\d{4,9}\/\S+$/.test(doi)
      ? `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}` : null)
}

function isRunning(run?: Run) {
  if (!run || (!run.id && run.error)) return false
  return !run.stage || run.stage.status === 'RUNNING' || run.stage.status === 'PENDING'
}

export function BenchmarkExplorer({ id, projectId, open, linkedIds, refreshPapers, onSearchStarted, openCitationGraph, onChoose, ref }: {
  id: string; projectId: string; open: boolean; linkedIds: string[]; refreshPapers: () => Promise<void>;
  onSearchStarted: (id: string) => void; openCitationGraph: (paper: CitationRoot) => void;
  onChoose: (query: string) => void; ref: Ref<{ search: (query: string) => boolean }>;
}) {
  const [discovery, setDiscovery] = useState<{ choices?: BenchmarkChoice[]; error?: string }>({})
  const [attempt, setAttempt] = useState(0)
  const discoveryRequest = useRef<{ projectId: string; attempt: number; result: Promise<BenchmarkChoice[]> } | undefined>(undefined)
  const [selectedKey, setSelectedKey] = useState<string>()
  const [runs, setRuns] = useState<Record<string, Run>>({})
  const starting = useRef(new Set<string>())
  const [added, setAdded] = useState<string[]>([])
  const [adding, setAdding] = useState<string>()
  const [addError, setAddError] = useState<string>()

  useEffect(() => {
    let active = true
    if (discoveryRequest.current?.projectId !== projectId || discoveryRequest.current.attempt !== attempt) {
      discoveryRequest.current = { projectId, attempt, result: discoverProfileBenchmarks(projectId) }
    }
    const { result } = discoveryRequest.current
    async function load() {
      try {
        const choices = await result
        if (active) setDiscovery({ choices })
      } catch (error) {
        if (active) setDiscovery({ error: describeError(error) })
      }
    }
    void load()
    return () => { active = false }
  }, [projectId, attempt])

  const selected = discovery.choices?.find((choice) => choiceKey(choice) === selectedKey)
  const run = selectedKey ? runs[selectedKey] : undefined
  const runId = run?.id
  const running = isRunning(run)
  const canPoll = open && Boolean(selected)

  useEffect(() => {
    if (!canPoll || !selectedKey || !runId || !running) return
    const key = selectedKey
    const searchId = runId
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function load() {
      let continuePolling = true
      try {
        const ranked = await getSearchStage(searchId, 'RANKED')
        if (!active) return
        const screened = ranked.papers.length === 0 ? await getSearchStage(searchId, 'SCREENED').catch(() => null) : undefined
        if (active) {
          continuePolling = isRunning({ id: searchId, stage: ranked })
          setRuns((previous) => {
            const lastScreened = screened === null && previous[key]?.screened ? previous[key].stage : null
            const papers = screened?.papers ?? lastScreened?.papers ?? ranked.papers
            return { ...previous, [key]: { id: searchId, stage: { ...ranked, papers },
              screened: Boolean(screened?.papers.length || lastScreened?.papers.length) } }
          })
        }
      } catch (error) {
        if (active) setRuns((previous) => ({ ...previous,
          [key]: { ...previous[key], error: describeError(error) },
        }))
      } finally {
        if (active && continuePolling) timer = setTimeout(() => void load(), 2000)
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [canPoll, selectedKey, runId, running])

  const reloadDiscovery = () => {
    setDiscovery({})
    setRuns((previous) => Object.fromEntries(Object.entries(previous).map(([key, run]) => [key, { ...run, expired: false }])))
    setAttempt((value) => value + 1)
  }

  const search = async (choice: BenchmarkChoice, retry = false) => {
    const key = choiceKey(choice)
    setAddError(undefined)
    if ((!retry && runs[key]) || starting.current.has(key)) return
    starting.current.add(key)
    setRuns((previous) => ({ ...previous, [key]: {} }))
    try {
      const { id: searchId } = await startBenchmarkPaperSearch(projectId, choice)
      setRuns((previous) => ({ ...previous, [key]: { id: searchId } }))
      onSearchStarted(searchId)
    } catch (error) {
      setRuns((previous) => ({ ...previous, [key]: { error: describeError(error), expired: error instanceof ApiError && error.status === 409 } }))
    } finally {
      starting.current.delete(key)
    }
  }

  useImperativeHandle(ref, () => ({
    search(query) {
      if (!selected || query !== selected.query.trim()) return false
      void search(selected)
      return true
    },
  }))

  const add = async (paperId: string) => {
    setAdding(paperId)
    setAddError(undefined)
    try {
      await linkSearchPaper(projectId, paperId)
      setAdded((previous) => [...previous, paperId])
      await refreshPapers()
    } catch (error) {
      setAddError(describeError(error))
    } finally {
      setAdding(undefined)
    }
  }

  const groups = new Map<string | null, BenchmarkChoice[]>()
  for (const choice of discovery.choices ?? []) {
    const group = groups.get(choice.scope) ?? []
    group.push(choice)
    groups.set(choice.scope, group)
  }
  const papers = run?.stage?.papers ?? []
  const source = selected && benchmarkSource(selected.plan)
  const baselines = (run?.stage?.benchmarkBaselines ?? []).filter((item) => item.benchmark === selected?.plan.name)

  return (
    <section id={id} aria-labelledby={id + '-heading'} hidden={!open} className="mb-4 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id + '-heading'} className="font-sans text-base font-semibold text-ink">Benchmarks from Understand</h3>
        {discovery.choices && <button type="button" className={pdfButton} onClick={reloadDiscovery}>Refresh benchmarks</button>}
      </div>
      {!discovery.choices && !discovery.error && <p role="status" className="mt-2 text-sm text-ink-soft">Finding benchmarks from your confirmed profile…</p>}
      {discovery.error && <div className="mt-2 flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-bad">{discovery.error}</p>
        <button type="button" className={pdfButton} onClick={reloadDiscovery}>Try again</button>
      </div>}
      {discovery.choices?.length === 0 && <p className="mt-2 text-sm text-ink-soft">No matching benchmarks found for this profile.</p>}
      {groups.size > 0 && <>
        <p className="mt-1 text-sm text-ink-soft">Choose a benchmark to fill the search box, then press Search.</p>
        <div className="my-3 space-y-2">
          {[...groups].map(([scope, choices]) => <div key={scope ?? ''}>
            {scope && <h4 className="mb-1 text-xs font-semibold text-ink-soft">{scope}</h4>}
            <div className="flex flex-wrap gap-2">
              {choices.map((choice) => <button key={choiceKey(choice)} type="button"
                className={clsx(pdfButton, 'min-h-11', selectedKey === choiceKey(choice) && 'border-brand bg-brand-soft text-brand')}
                aria-pressed={selectedKey === choiceKey(choice)} onClick={() => {
                  setSelectedKey(choiceKey(choice))
                  setAddError(undefined)
                  onChoose(choice.query)
                }}>{choice.plan.name}</button>)}
            </div>
          </div>)}
        </div>
      </>}
      {selected && <section aria-label={`${selected.plan.name} results`} className="min-w-0 border-t border-line pt-3">
        <h4 className="font-sans text-sm font-semibold text-ink">{selected.plan.name}</h4>
        <p className="mt-1 break-words text-sm text-ink-soft">{selected.plan.task}</p>
        {source && <a href={source} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-xs font-medium text-brand underline">Benchmark source</a>}
        {running && <p role="status" className="my-2 text-sm text-ink-soft">{papers.length > 0 ? 'Checking for more papers…' : 'Finding papers for this benchmark…'}</p>}
        {run?.error && <p role="alert" className="my-2 text-sm text-bad">{run.error}</p>}
        {run?.stage?.status === 'FAILED' && <p role="alert" className="my-2 text-sm text-bad">Paper search interrupted.</p>}
        {!running && run && (run.error || run.stage?.status === 'FAILED') && !run.expired &&
          <button type="button" className={pdfButton} onClick={() => void search(selected, true)}>Retry paper search</button>}
        {run?.stage?.status === 'COMPLETED' && papers.length === 0 && <p className="my-2 text-sm text-ink-soft">No papers found for this benchmark.</p>}
        {papers.length > 0 && <>
          <h5 className="mt-2 text-sm font-medium text-ink">{run?.screened ? 'Screened papers' : 'Ranked papers'}</h5>
          <ul aria-label={`Papers for ${selected.plan.name}`} className="divide-y divide-line">
            {papers.map((paper) => {
              const href = publicLink(paper.sourceUrl)
              const linked = linkedIds.includes(paper.id) || added.includes(paper.id)
              return <li key={paper.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-ink">{paper.title}</p>
                  <p className="mt-0.5 break-words text-xs text-ink-soft">{[paper.authors?.join(', '), paper.publicationYear, paper.publicationVenue].filter(Boolean).join(' · ')}</p>
                   <div className="flex flex-wrap items-center gap-x-3">
                     {href && <a href={href} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-xs text-brand underline">Open paper source</a>}
                     <CitationGraphButton paper={{ id: paper.id, title: paper.title, year: paper.publicationYear,
                       citationCount: paper.citationCount }} onOpen={openCitationGraph} />
                   </div>
                </div>
                <button type="button" aria-label={linked ? `${paper.title} is in the project` : `Add ${paper.title} to the project`}
                  disabled={linked || !!adding} className={clsx(pdfButton, 'min-h-11 shrink-0')} onClick={() => void add(paper.id)}>
                  {linked ? 'In project' : adding === paper.id ? 'Adding…' : 'Add'}
                </button>
              </li>
            })}
          </ul>
        </>}
        {addError && <p role="alert" className="mt-2 text-sm text-bad">{addError}</p>}
        {(run?.id || baselines.length > 0) && <BenchmarkBaselinePanel snapshots={baselines} benchmark={selected.plan.name} running={running} />}
      </section>}
    </section>
  )
}
