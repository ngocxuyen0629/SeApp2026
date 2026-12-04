import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import clsx from 'clsx'
import { ArrowRight, BarChart3, Check, ChevronDown, Download, ExternalLink, FileUp, History, Loader2, Plus, Sparkles, Table2, Trash2, X } from 'lucide-react'
import { addPaperManually, describeError, getSearchBenchmarkEvidence, getSearchStage, linkSearchPaper, listSearches, patchPaper, removePaper, saveNote, searchOpenAlexPapers, toSearchPaper, type BenchmarkEvidence, type PaperSearchView, type PastSearch, type ResultsTab } from '@/api/client'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Badge } from '@/components/ui'
import { LevelBadge } from '@/components/badges'
import { authorsShort, formatDateTime } from '@/lib/labels'
import { downloadText, toBibTeX } from '@/lib/evidence'
import { Search } from 'lucide-react'
import { useProject } from '@/store/project'
import type { Paper } from '@/types'
import { BenchmarkBaselinePanel } from './BenchmarkBaselinePanel'
import { BenchmarkSuggestionsPanel } from './BenchmarkSuggestionsPanel'
import { CitationGraphButton, PaperCitationGraph, type CitationRoot } from './PaperCitationGraph'
import { BenchmarkEvidencePanel } from './BenchmarkEvidencePanel'
import { PaperPdfUpload } from './PaperPdfUpload'
import { CARD, Chips, H3, SUMMARY, Toolbar, byRank, stagger } from './shared'

/** Add a paper the search missed, by typing what is known about it. */
function AddPaperForm() {
  const { bundle, refresh } = useProject()
  const [f, setF] = useState({ title: '', doi: '', year: '', venue: '', url: '', authors: '', abstract: '' })
  const [state, setState] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'failed'; text?: string }>({ kind: 'idle' })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF((v) => ({ ...v, [k]: e.target.value })); setState({ kind: 'idle' }) }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!f.title.trim()) return
    const year = f.year.trim() ? Number(f.year) : undefined
    if (year !== undefined && (!Number.isInteger(year) || year < 1000 || year > 2100)) { setState({ kind: 'failed', text: 'Year must be a four-digit number.' }); return }
    setState({ kind: 'saving' })
    try {
      await addPaperManually(bundle!.project.id, { title: f.title, doi: f.doi, year, venue: f.venue, url: f.url, abstract: f.abstract, authors: f.authors.split(/[;\n]/).map((a) => a.trim()).filter(Boolean) })
      await refresh()
      setF({ title: '', doi: '', year: '', venue: '', url: '', authors: '', abstract: '' })
      setState({ kind: 'saved', text: 'Paper added to the project.' })
    } catch (err) { setState({ kind: 'failed', text: describeError(err) }) }
  }
  const input = 'mt-1 h-9 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm outline-none focus:border-brand'
  return (
    <details className="mb-3">
      <summary className="cursor-pointer text-sm font-medium text-brand">Add a paper by hand</summary>
      <form onSubmit={submit} className="mt-2 grid gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2">
        <label className="text-xs font-medium text-ink-soft sm:col-span-2">Title *<input value={f.title} onChange={set('title')} required className={input} /></label>
        <label className="text-xs font-medium text-ink-soft">Authors <span className="font-normal text-ink-faint">(separate with ; )</span><input value={f.authors} onChange={set('authors')} className={input} /></label>
        <label className="text-xs font-medium text-ink-soft">DOI<input value={f.doi} onChange={set('doi')} className={input} /></label>
        <label className="text-xs font-medium text-ink-soft">Year<input value={f.year} onChange={set('year')} inputMode="numeric" className={input} /></label>
        <label className="text-xs font-medium text-ink-soft">Journal or venue<input value={f.venue} onChange={set('venue')} className={input} /></label>
        <label className="text-xs font-medium text-ink-soft sm:col-span-2">Link<input value={f.url} onChange={set('url')} type="url" className={input} /></label>
        <label className="text-xs font-medium text-ink-soft sm:col-span-2">Abstract<textarea value={f.abstract} onChange={set('abstract')} rows={3} className="mt-1 w-full resize-none rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm outline-none focus:border-brand" /></label>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button type="submit" disabled={!f.title.trim() || state.kind === 'saving'} className="btn-aurora inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-sm font-semibold disabled:opacity-40">
            {state.kind === 'saving' && <Loader2 aria-hidden size={14} className="animate-spin" />}Add paper
          </button>
          <span role={state.kind === 'failed' ? 'alert' : 'status'} className={clsx('text-xs', state.kind === 'failed' ? 'text-bad' : 'text-ok')}>{state.text}</span>
        </div>
      </form>
    </details>
  )
}

function PastSearches({ rows, activeId, busy, onChoose }: {
  rows: PastSearch[]; activeId?: string; busy: boolean; onChoose: (search: PastSearch) => void
}) {
  const disclosure = useRef<HTMLDetailsElement>(null)
  if (rows.length === 0) return null
  return (
    <details ref={disclosure} className="relative min-w-0">
      <summary className="flex h-9 cursor-pointer items-center gap-2 rounded-full border border-line bg-surface px-3 text-sm font-medium text-ink">
        <History aria-hidden size={14} />Earlier searches · {rows.length}<ChevronDown aria-hidden size={13} />
      </summary>
      <div className="mt-2 rounded-xl border border-line bg-surface p-2 shadow-pop sm:absolute sm:right-0 sm:top-full sm:z-20 sm:w-96">
        <ul aria-label="Earlier searches" className="max-h-[min(22rem,55vh)] space-y-2 overflow-y-auto">
          {rows.map((s) => (
            <li key={s.id}>
              <button type="button" disabled={busy} aria-current={activeId === s.id}
                onClick={() => { onChoose(s); if (disclosure.current) disclosure.current.open = false }}
                className="flex w-full items-start justify-between gap-2 rounded-lg p-2 text-left hover:bg-canvas disabled:opacity-40">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-ink" title={s.query}>{s.query}</span>
                  <span className="mt-0.5 block text-xs text-ink-soft">{s.provider} · {s.resultCount} found · {formatDateTime(s.createdAt)}{s.error ? ` · ${s.error}` : ''}</span>
                </span>
                {activeId === s.id && <Check aria-hidden size={15} className="shrink-0 text-brand" />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}

const SEARCH_VIEWS = [
  { id: 'RANKED', label: 'Best match', description: 'The final list, ranked by how well each paper matches and by its benchmark scores.' },
  { id: 'VERIFIED', label: 'Checked', description: 'Papers whose results passed the check, in the order the search found them.' },
  { id: 'SCREENED', label: 'All found', description: 'Every paper the search kept after its first screening, before checking and ranking.' },
] as const

function SearchStages({ searches, term, openCitationGraph }: {
  searches: PastSearch[]; term: string; openCitationGraph: (paper: CitationRoot) => void
}) {
  const { bundle, refresh, benchmarkSelection, setBenchmarkSelection, retryAutomaticSearch, thinking } = useProject()
  const [selection, setSelection] = useState(benchmarkSelection?.searchId)
  const [chosenBenchmark, setChosenBenchmark] = useState(benchmarkSelection)
  const [view, setView] = useState<PaperSearchView>('RANKED')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const search = searches.find((item) => item.id === selection) ?? searches[0]
  const running = search.status === 'RUNNING' || search.status === 'PENDING'
  const key = search.id
  const [data, setData] = useState<({ key: string; view: PaperSearchView; error?: string } & Awaited<ReturnType<typeof getSearchStage>>) | null>(null)
  const [evidence, setEvidence] = useState<{ key: string; rows: BenchmarkEvidence[]; error?: string } | null>(null)
  const selectedData = data?.key === key ? data : null
  const current = selectedData?.view === view ? selectedData : null
  const baselines = selectedData?.benchmarkBaselines
  const hasSavedBenchmarks = Boolean(search.benchmarks?.length)
  const benchmarks = [...new Set([...(search.benchmarks ?? []), ...(baselines?.map((item) => item.benchmark) ?? [])])]
  const benchmark = benchmarks.find((name) => chosenBenchmark?.searchId === key && chosenBenchmark.benchmark === name)
    ?? baselines?.find((item) => item.results.length > 0)?.benchmark ?? benchmarks[0]
  const benchmarkBaselines = baselines?.filter((item) => item.benchmark === benchmark)
  const linked = new Set(bundle!.papers.map((paper) => paper.id))

  useEffect(() => {
    if (benchmarkSelection?.searchId !== (benchmark ? key : undefined) || benchmarkSelection?.benchmark !== benchmark) {
      setBenchmarkSelection(benchmark ? { searchId: key, benchmark } : undefined)
    }
  }, [benchmarkSelection, benchmark, key, setBenchmarkSelection])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function load() {
      try {
        const result = await getSearchStage(key, view)
        if (active) setData({ key, view, ...result })
      } catch (err) {
        if (active) setData((previous) => {
          if (previous?.key === key && previous.view === view) return { ...previous, error: describeError(err) }
          return { key, view, papers: [], status: undefined, error: describeError(err),
            benchmarkBaselines: previous?.key === key ? previous.benchmarkBaselines : undefined }
        })
      } finally {
        if (active && running) timer = setTimeout(() => void load(), 3000)
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [key, view, running])

  useEffect(() => {
    if (!hasSavedBenchmarks) return
    let active = true
    getSearchBenchmarkEvidence(key)
      .then((rows) => { if (active) setEvidence({ key, rows }) })
      .catch(() => { if (active) setEvidence({ key, rows: [], error: 'Could not load benchmark evidence.' }) })
    return () => { active = false }
  }, [key, hasSavedBenchmarks])

  const add = async (id: string) => {
    setError(null)
    setBusy(id)
    try {
      await linkSearchPaper(bundle!.project.id, id)
      await refresh()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(null)
    }
  }

  const visible = current?.papers.filter((paper) => !term ||
    `${paper.title} ${paper.authors.join(' ')} ${paper.publicationVenue ?? ''} ${paper.abstractText ?? ''}`.toLowerCase().includes(term)) ?? []
  const benchmarkEvidence = evidence?.key === key ? evidence.rows.filter((row) => row.benchmark === benchmark) : []
  return (
    <section aria-label="Search results by stage" className="mb-4">
      <p className="mb-1 text-xs text-ink-soft">Everything the paper search returned, by stage. Add any paper that is not in the project yet.</p>
      <div className="flex flex-wrap items-center gap-x-3 border-b border-line">
        <div className="flex flex-wrap gap-x-2" role="group" aria-label="Search result stage">
          {SEARCH_VIEWS.map(({ id, label, description }) => (
            <button key={id} type="button" aria-pressed={view === id} aria-description={description} title={description}
              onClick={() => setView(id)} className={clsx(
                '-mb-px min-h-11 whitespace-nowrap border-b-2 px-2.5 text-sm font-medium focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-brand',
                view === id ? 'border-brand text-ink' : 'border-transparent text-ink-soft hover:text-ink',
              )}>{label}</button>
          ))}
        </div>
        {searches.length > 1 && (
          <select aria-label="Choose literature search" value={key} onChange={(event) => setSelection(event.target.value)}
            className="my-1 ml-auto min-h-11 max-w-full rounded-md border border-line bg-surface px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brand sm:max-w-56">
            {searches.map((search) => <option key={search.id} value={search.id}>{formatDateTime(search.createdAt)} · {search.query}</option>)}
          </select>
        )}
        {benchmarks.length > 1 && (
          <label className="my-1 flex max-w-full items-center gap-1.5 text-xs text-ink-soft" title="The shared test a paper reports its score on. Mostly used in machine-learning papers.">
            <span>Benchmark scores (ML papers)</span>
            <select aria-label="Choose benchmark to compare" value={benchmark}
              onChange={(event) => setChosenBenchmark({ searchId: key, benchmark: event.target.value })}
              className="min-h-11 max-w-full rounded-md border border-line bg-surface px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brand sm:max-w-56">
              {benchmarks.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        )}
      </div>
      {search.status === 'FAILED' && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-bad" role="status">
        <span>Search interrupted. Saved results are still available.</span>
        {search.afterClarification && <button type="button" onClick={() => void retryAutomaticSearch()}
          disabled={thinking} className="min-h-11 px-2 font-medium text-brand underline disabled:opacity-50">Retry search</button>}
      </div>}
      {benchmarkBaselines && <BenchmarkBaselinePanel key={`${key}:${benchmark}`} snapshots={benchmarkBaselines}
        benchmark={benchmark} running={running} />}
      {!current && <p role="status" className="mt-3 text-sm text-ink-soft">Loading papers…</p>}
      {(current?.error || error) && <p role="alert" className="mt-3 text-sm text-bad">{current?.error || error}</p>}
      {current && (!current.error || current.papers.length > 0) && <>
        {visible.length === 0 && <p className="py-3 text-sm text-ink-soft">{running ? 'Looking for papers…' : 'No papers in this view.'}</p>}
        <ol aria-label="Search results" className="max-h-[32rem] divide-y divide-line overflow-y-auto">
          {visible.map((paper) => <li key={paper.id} className="flex items-start justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink">{paper.title}</p>
              <p className="mt-0.5 text-xs text-ink-soft">{[authorsShort(paper.authors), paper.publicationYear, paper.publicationVenue].filter(Boolean).join(' · ')}</p>
              {paper.fullTextSource === 'paperswithcode_markdown' && <Badge className="mt-1">Papers with Code</Badge>}
              {paper.fullTextSource === 'abstract_only' && <Badge tone="warn" className="mt-1">Abstract only</Badge>}
              {paper.fullTextSource === 'unavailable' && <Badge tone="warn" className="mt-1">Full text unavailable</Badge>}
              {paper.abstractText && <details className="mt-1 text-xs text-ink-soft"><summary className="cursor-pointer">Abstract</summary><p className="mt-1">{paper.abstractText}</p></details>}
              <div className="mt-1 flex flex-wrap items-center gap-x-3">
                {paper.sourceUrl && /^https?:\/\//i.test(paper.sourceUrl) && <a href={paper.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-brand">Open source <ExternalLink aria-hidden size={11} /></a>}
                <CitationGraphButton paper={{ id: paper.id, title: paper.title, year: paper.publicationYear,
                  citationCount: paper.citationCount }} onOpen={openCitationGraph} />
              </div>
            </div>
            <button type="button" aria-label={linked.has(paper.id) ? `${paper.title} is in the project` : `Add ${paper.title} to the project`}
              disabled={linked.has(paper.id) || busy !== null} onClick={() => void add(paper.id)}
              className="shrink-0 rounded-lg border border-line-strong px-2.5 py-1.5 text-xs font-medium text-ink hover:border-brand disabled:opacity-50">
              {linked.has(paper.id) ? 'In project' : busy === paper.id ? 'Adding…' : 'Add'}
            </button>
          </li>)}
        </ol>
      </>}
      {baselines === undefined && evidence?.key === key && evidence.error && <p role="alert" className="mt-3 text-sm text-bad">{evidence.error}</p>}
      {baselines === undefined && benchmarkEvidence.length > 0 && <section aria-label="Search benchmark evidence" className="mt-3 rounded-xl border border-line bg-surface p-3">
        <h3 className="font-sans text-sm font-semibold text-ink">Benchmark scores (ML papers)</h3>
        <p className="mt-0.5 text-xs text-ink-soft">Scores these papers report on {benchmark}, a shared test used to compare machine-learning methods, with the quote behind each score.</p>
        {benchmarkEvidence.map((snapshot, index) => <BenchmarkEvidencePanel key={index} evidence={snapshot} />)}
      </section>}
    </section>
  )
}

const READ_OPTIONS: { id: Paper['readStatus']; label: string }[] = [
  { id: 'unread', label: 'Unread' }, { id: 'reading', label: 'Reading' }, { id: 'read', label: 'Read' },
]

type Which = 'all' | 'included' | 'undecided'
type SortBy = 'rank' | 'year' | 'citations'

export function PapersPanel({ onAsk, onCompare = () => onAsk('Compare methods'), onGoTo }: {
  onAsk: (text: string) => void
  onCompare?: () => void
  /** Opens another tab without running anything; used for "Go to Compare" once every included paper is compared. */
  onGoTo?: (tab: ResultsTab) => void
}) {
  const { bundle, updatePaper, thinking, benchmarkSelection, setBenchmarkSelection, refresh } = useProject()
  const b = bundle!
  const [which, setWhich] = useState<Which>('all')
  const [q, setQ] = useState('')
  const [draftQuery, setDraftQuery] = useState<string>()
  const [searchBenchmark, setSearchBenchmark] = useState<string>()
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchError, setSearchError] = useState('')
  const searchInFlight = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const [sortBy, setSortBy] = useState<SortBy>('rank')
  const [pdfOpen, setPdfOpen] = useState(false)
  const [citationRoot, setCitationRoot] = useState<CitationRoot | null>(null)
  const pdfFormId = useId()
  const benchmarkExplorerId = useId()
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [preferredSearchId, setPreferredSearchId] = useState<string>()
  const [ranked, setRanked] = useState<{ id: string; papers: Paper[]; error?: string }>()
  const [addingPaper, setAddingPaper] = useState<string>()
  const [history, setHistory] = useState<{ projectId: string; rows: PastSearch[] } | null>(null)
  const projectId = b.project.id
  const searches = history?.projectId === projectId ? history.rows : []
  const initialSearch = searches.find((search) => search.afterClarification && !search.benchmarkSearch)
    ?? [...searches].reverse().find((search) => !search.benchmarkSearch && search.status === 'COMPLETED')
  const chosenSearch = searches.find((search) => search.id === preferredSearchId) ?? initialSearch
  const metadataSearch = chosenSearch && !chosenSearch.benchmarkSearch ? chosenSearch : undefined
  const profileQuery = initialSearch?.query ?? b.clarification?.searchQuery
  const paperQuery = draftQuery ?? chosenSearch?.query ?? profileQuery ?? b.project.originalIdea
  const submitSearch = async (event: FormEvent) => {
    event.preventDefault()
    const value = paperQuery.trim()
    if (thinking || searchInFlight.current || !value) return
    searchInFlight.current = true
    setSearchBusy(true)
    setSearchError('')
    try {
      const search = await searchOpenAlexPapers(projectId, value, searchBenchmark)
      setDraftQuery(value)
      setBenchmarkSelection(undefined)
      setPreferredSearchId(search.id)
    } catch (error) {
      setSearchError(describeError(error))
    } finally {
      searchInFlight.current = false
      setSearchBusy(false)
    }
  }
  const chooseEarlierSearch = (search: PastSearch) => {
    setDraftQuery(search.query)
    setSearchBenchmark(search.provider === 'openalex' && search.benchmarks?.length === 1 ? search.benchmarks[0] : undefined)
    setSearchError('')
    setBenchmarkSelection(undefined)
    setPreferredSearchId(search.id)
  }
  const activeSearch = searches.some((search) => search.status === 'RUNNING' || search.status === 'PENDING')
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let foundPreferred = !preferredSearchId
    async function load() {
      try {
        const rows = await listSearches(projectId)
        if (active) {
          setHistory({ projectId, rows })
          foundPreferred ||= rows.some((search) => search.id === preferredSearchId)
          if (activeSearch && !rows.some((search) => search.status === 'RUNNING' || search.status === 'PENDING')) {
            void refresh()
          }
        }
      } catch { /* keep saved searches visible during a transient refresh failure */ }
      if (active && (thinking || activeSearch || !foundPreferred)) timer = setTimeout(() => void load(), 3000)
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, thinking, b.papers.length, activeSearch, preferredSearchId, refresh])
  const rankedSearchId = metadataSearch?.id
  const rankedSearchStatus = metadataSearch?.status
  useEffect(() => {
    if (!rankedSearchId) return
    let active = true
    getSearchStage(rankedSearchId, 'RANKED').then(
      ({ papers }) => { if (active) setRanked({ id: rankedSearchId, papers: papers.map(toSearchPaper) }) },
      (error: unknown) => { if (active) setRanked({ id: rankedSearchId, papers: [], error: describeError(error) }) },
    )
    return () => { active = false }
  }, [rankedSearchId, rankedSearchStatus])
  const staged = searches.filter((search) => search.benchmarkSearch && search.status !== 'PENDING')
  const term = q.trim().toLowerCase()
  const savedPapers = new Map(b.papers.map((paper) => [paper.id, paper]))
  const results = ranked?.id === rankedSearchId ? ranked : undefined
  const searchPapers = results && !results.error
    ? results.papers.map((paper) => savedPapers.get(paper.id) ?? paper)
    : b.papers
  const papers = [...searchPapers].sort(sortBy === 'year' ? (a, c) => c.year - a.year
    : sortBy === 'citations' ? (a, c) => c.citations - a.citations : results ? () => 0 : byRank)
    .filter((p) => which === 'all' || (p.selection === 'selected') === (which === 'included'))
    .filter((p) => !term || `${p.title} ${p.authors.join(' ')} ${p.venue} ${p.abstract} ${p.tags.join(' ')}`.toLowerCase().includes(term))
  const included = b.papers.filter((p) => p.selection === 'selected').length
  const bag = b.papers.filter((p) => p.selection === 'selected')
  // Every included paper already has a row in the matrix: the next action only opens Compare, it does not rerun it.
  // A newly chosen benchmark still needs its own comparison run, so it keeps the compare action available.
  const compared = included > 0 && bag.every((p) => b.analyses.some((a) => a.paperId === p.id)) && !benchmarkSelection
  const kw = b.clarification?.keywords
  const addToComparison = async (paperId: string) => {
    setAddingPaper(paperId)
    setSearchError('')
    try {
      await linkSearchPaper(projectId, paperId)
      await patchPaper(projectId, paperId, { selection: 'selected' })
    } catch (error) {
      setSearchError(describeError(error))
    } finally {
      await refresh()
      setAddingPaper(undefined)
    }
  }
  return (
    <>
      <div className="@container">
        <div className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_17rem]">
          <aside aria-label="Papers to compare" className="@3xl:order-2">
            <div className="rounded-xl border border-line bg-surface p-4 @3xl:sticky @3xl:top-0">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-sans text-sm font-semibold tracking-normal text-ink">Papers to compare</h3>
                 <span className="tabular rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">{included} chosen</span>
              </div>
              <div className="mt-3">
                 <p className="text-xs text-ink-soft">{included > 0 ? 'Ready to compare.' : 'Select papers from any search to compare them.'}</p>
              </div>
              {bag.length > 0 && (
                <ul className="mt-3 max-h-56 space-y-1 overflow-y-auto border-t border-line pt-3">
                  {bag.map((p) => (
                    <li key={p.id} className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs text-ink hover:bg-sunken">
                       <span className="min-w-0 flex-1"><span className="line-clamp-2 font-medium">{p.title}</span><span className="text-ink-faint">{[p.authors.length ? authorsShort(p.authors) : '', p.year || ''].filter(Boolean).join(' · ')}</span></span>
                      <button type="button" aria-label={`Stop including ${p.title}`} title="Stop including" onClick={() => updatePaper(p.id, { selection: 'candidate' })}
                        className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-ink-faint hover:bg-bad-bg hover:text-bad"><X aria-hidden size={13} /></button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-3 space-y-2">
                {compared && onGoTo ? (
                  <button type="button" onClick={() => onGoTo('matrix')}
                    className="btn-aurora flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold">
                    Go to Compare <ArrowRight aria-hidden size={15} />
                  </button>
                ) : (
                   <button type="button" onClick={onCompare} disabled={!included || thinking}
                    className="btn-aurora flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold disabled:opacity-40">
                    {thinking ? <Loader2 aria-hidden size={15} className="animate-spin" /> : <Table2 aria-hidden size={15} />}
                     {included ? `Compare ${included} ${included === 1 ? 'paper' : 'papers'}` : 'Compare papers'}
                  </button>
                )}
                <button type="button" onClick={() => downloadText('papers.bib', toBibTeX(bag), 'text/plain')} disabled={included === 0}
                  className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface text-sm font-medium text-ink transition-colors hover:border-brand hover:text-brand disabled:opacity-40">
                  <Download aria-hidden size={14} />Export BibTeX
                </button>
              </div>
            </div>
          </aside>
          <div className="min-w-0">
             <section aria-label="Literature discovery" className="mb-4 rounded-xl border border-line bg-surface p-3 sm:p-4">
               <h2 className="mb-2 font-sans text-base font-semibold tracking-normal text-ink">Search papers</h2>
               <form onSubmit={submitSearch} className="flex min-w-0 items-center gap-2">
                 <input ref={searchInput} type="search" aria-label="Search papers" value={paperQuery}
                   onChange={(event) => {
                     const value = event.target.value
                     setDraftQuery(value)
                     if (searchBenchmark && !value.toLowerCase().includes(searchBenchmark.toLowerCase())) setSearchBenchmark(undefined)
                     setSearchError('')
                   }} placeholder="Enter a title, keywords, or a benchmark query" readOnly={searchBusy}
                   className="h-11 min-w-0 flex-1 rounded-lg border border-line-strong bg-canvas px-3 text-sm text-ink outline-none focus:border-brand focus:ring-1 focus:ring-brand" />
                 <button type="submit" disabled={searchBusy || thinking || !paperQuery.trim()}
                   className="btn-aurora inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold disabled:opacity-50 sm:px-4">
                   {searchBusy ? <Loader2 aria-hidden size={15} className="animate-spin" /> : <Search aria-hidden size={15} />}Search
                 </button>
               </form>
               <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                 <button type="button" className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-medium text-brand hover:underline"
                   aria-expanded={suggestionsOpen} aria-controls={benchmarkExplorerId}
                   onClick={() => setSuggestionsOpen(!suggestionsOpen)}>
                   <Sparkles aria-hidden size={15} />Benchmark suggestions
                 </button>
                 <button type="button" className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-medium text-ink hover:underline"
                   aria-expanded={pdfOpen} aria-controls={pdfOpen ? pdfFormId : undefined} onClick={() => setPdfOpen(!pdfOpen)}>
                   <FileUp size={15} aria-hidden />Upload PDF
                 </button>
               </div>
               <div id={benchmarkExplorerId} hidden={!suggestionsOpen}>
                 {suggestionsOpen && <BenchmarkSuggestionsPanel key={projectId} projectId={projectId} paperSearchBusy={searchBusy}
                   onChooseQuery={(query, benchmark) => {
                     setDraftQuery(query)
                     setSearchBenchmark(benchmark)
                     setSearchError('')
                     setSuggestionsOpen(false)
                     searchInput.current?.focus()
                   }} />}
               </div>
               <PaperPdfUpload key={projectId} projectId={projectId} paperCount={b.papers.length} benchmark={benchmarkSelection?.benchmark} formId={pdfFormId}
                 open={pdfOpen} onOpenChange={setPdfOpen} refreshPapers={refresh} />
               {searchBusy && <p role="status" className="mt-2 text-sm text-ink-soft">Searching OpenAlex…</p>}
               {searchError && <p role="alert" className="mt-2 text-sm text-bad">{searchError}</p>}
             </section>
             <AddPaperForm />
             {(profileQuery || !!kw?.core.length) && <details className="mb-3">
               <summary className={SUMMARY}>Profile search context</summary>
               {profileQuery && <code className="mt-2 block break-words text-xs text-ink-soft">{profileQuery}</code>}
               {!!kw?.core.length && <div className="mt-2 flex flex-wrap items-center gap-1.5">
                 <span className="text-xs text-ink-soft">Filter by term</span>
                 {kw.core.slice(0, 6).map((term) => (
                   <button key={term} type="button" aria-pressed={q === term} onClick={() => setQ(q === term ? '' : term)}
                     className={clsx('min-h-8 rounded-md border px-2.5 text-xs', q === term ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong bg-surface text-ink-soft')}>
                     {term}
                   </button>
                 ))}
               </div>}
             </details>}
             <Toolbar>
               <Chips<Which> label="Show papers" value={which} onChange={setWhich} options={[
                 { id: 'all', label: 'All' },
                 { id: 'included', label: 'In comparison', count: included },
                 { id: 'undecided', label: 'Not selected' },
               ]} />
              <label className="flex items-center gap-1.5 text-xs text-ink-soft">
                <span>Sort by</span>
                <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} className="h-8 rounded-lg border border-line-strong bg-surface px-2 text-xs text-ink outline-none focus:border-brand">
                  <option value="rank">Best match</option><option value="year">Newest</option><option value="citations">Most cited</option>
                </select>
              </label>
            </Toolbar>
             <div className="relative mb-3 flex flex-wrap items-center justify-between gap-2">
               <div className="flex flex-wrap items-baseline gap-x-2">
                 <h2 className="font-sans text-lg font-semibold tracking-normal text-ink">Search results</h2>
                 <span className="text-xs tabular text-ink-soft">{chosenSearch?.resultCount ?? b.papers.length} found</span>
               </div>
               <PastSearches rows={searches} activeId={chosenSearch?.id} busy={searchBusy} onChoose={chooseEarlierSearch} />
             </div>
             {metadataSearch && !results && <p role="status" className="text-sm text-ink-soft">Loading papers…</p>}
             {results?.error && <p role="alert" className="text-sm text-bad">{results.error}</p>}
             {chosenSearch?.status === 'FAILED' && !chosenSearch.benchmarkSearch &&
               <p role="status" className="text-sm text-bad">{chosenSearch.error || 'Search interrupted.'}</p>}
             {!chosenSearch?.benchmarkSearch && (!metadataSearch || results) && <>
               {papers.length === 0 && <p className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-soft">No papers match these filters.</p>}
               <ul aria-label="Papers" className="space-y-2.5">
                 {papers.map((p, i) => <PaperCard key={p.id} i={i} p={p} openCitationGraph={setCitationRoot}
                   unlinked={!savedPapers.has(p.id)} addingPaper={addingPaper}
                   onSelect={(selection) => savedPapers.has(p.id) ? updatePaper(p.id, { selection }) : void addToComparison(p.id)} />)}
               </ul>
             </>}
             {staged.length > 0 && (!preferredSearchId || chosenSearch?.benchmarkSearch) && <div className="mt-6 border-t border-line pt-4">
               <SearchStages key={preferredSearchId ?? projectId}
                 searches={chosenSearch?.benchmarkSearch ? [chosenSearch, ...staged.filter(({ id }) => id !== chosenSearch.id)] : staged}
                 term={term} openCitationGraph={setCitationRoot} />
             </div>}
          </div>
        </div>
      </div>
      <PaperCitationGraph key={projectId} projectId={projectId} paper={citationRoot} onClose={() => setCitationRoot(null)} />
    </>
  )
}

/** Your own notes and bookkeeping for one paper, kept apart from what was extracted from it. */
function PaperTools({ p }: { p: Paper }) {
  const { bundle, updatePaper, refresh } = useProject()
  const [note, setNote] = useState(p.note ?? '')
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const projectId = bundle!.project.id
  const save = async () => {
    setState('saving')
    try { await saveNote(projectId, p.id, note); await refresh(); setState('saved') } catch { setState('failed') }
  }
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const cancelRemove = useCallback(() => setConfirming(false), [])
  const remove = async () => {
    setRemoving(true)
    setRemoveError(null)
    try { await removePaper(projectId, p.id); setConfirming(false); await refresh() }
    catch (err) { setConfirming(false); setRemoveError(describeError(err)) }
    finally { setRemoving(false) }
  }
  return (
    <div className="mt-3 space-y-2.5 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span id={`read-${p.id}`} className="text-xs font-medium text-ink-soft">Reading</span>
        <div role="group" aria-labelledby={`read-${p.id}`} className="flex gap-1">
          {READ_OPTIONS.map((o) => (
            <button key={o.id} type="button" aria-pressed={p.readStatus === o.id} onClick={() => updatePaper(p.id, { readStatus: o.id })}
              className={clsx('h-7 rounded-full px-3 text-xs font-medium transition-colors',
                p.readStatus === o.id ? 'btn-aurora' : 'border border-line-strong text-ink-soft hover:border-brand hover:text-brand')}>
              {o.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => { setRemoveError(null); setConfirming(true) }} className="ml-auto inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs text-ink-faint transition-colors hover:bg-bad-bg hover:text-bad">
          <Trash2 aria-hidden size={13} /> Remove
        </button>
      </div>
      {removeError && <p role="alert" className="text-xs text-bad">Could not remove this paper. {removeError}</p>}
      {confirming && (
        <ConfirmDialog title="Remove this paper from the project?" confirmLabel={removing ? 'Removing…' : 'Remove paper'} busy={removing}
          onConfirm={() => void remove()} onCancel={cancelRemove}>
          <p>“{p.title}” will be deleted from this project.</p>
           {p.selection === 'selected' && <p className="mt-2">To keep it in the project but leave it out of Compare, click In comparison to undo the selection.</p>}
        </ConfirmDialog>
      )}
      <div>
        <label htmlFor={`note-${p.id}`} className="text-xs font-medium text-ink-soft">Your note <span className="font-normal text-ink-faint">(only you wrote this)</span></label>
        <textarea id={`note-${p.id}`} rows={2} value={note} onChange={(e) => { setNote(e.target.value); setState('idle') }}
          className="mt-1 w-full resize-none rounded-lg border border-line-strong bg-canvas px-3 py-2 text-sm outline-none focus:border-brand" />
        <div className="mt-1 flex items-center gap-2">
          <button type="button" onClick={save} disabled={state === 'saving' || note === (p.note ?? '')}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line-strong px-3 text-xs font-medium text-ink-soft hover:border-brand hover:text-brand disabled:opacity-40">
            {state === 'saving' && <Loader2 aria-hidden size={12} className="animate-spin" />}Save note
          </button>
          <span role="status" className="text-xs text-ink-faint">{state === 'saved' ? 'Saved' : state === 'failed' ? 'Could not save, try again' : ''}</span>
        </div>
      </div>
    </div>
  )
}

function PaperCard({ p, i, onSelect, openCitationGraph, unlinked, addingPaper }: {
  p: Paper; i: number; onSelect: (s: Paper['selection']) => void; openCitationGraph: (paper: CitationRoot) => void
  unlinked: boolean; addingPaper?: string
}) {
  const included = p.selection === 'selected'
  const abstractId = useId()
  const abstractRef = useRef<HTMLParagraphElement>(null)
  const [abstractOpen, setAbstractOpen] = useState(false)
  const [abstractClipped, setAbstractClipped] = useState(false)
  const source = /^https?:\/\//i.test(p.url) ? p.url : undefined
  useEffect(() => {
    const paragraph = abstractRef.current
    if (!paragraph || abstractOpen) return
    const measure = () => setAbstractClipped(paragraph.scrollHeight > paragraph.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(paragraph)
    return () => observer.disconnect()
  }, [p.abstract, abstractOpen])

  return (
    <li style={stagger(i)} className={clsx(CARD, 'relative overflow-hidden !rounded-xl', included && 'border-brand/40')}>
      <span aria-hidden className={clsx('absolute inset-y-4 left-0 w-1.5 rounded-r-full transition-colors', included ? 'bg-brand' : 'bg-transparent')} />
       <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
         <div className="min-w-0 flex-1 basis-full sm:basis-0">
           <h3 className={clsx(H3, 'mb-1 break-words text-base text-ink')}>{p.title}</h3>
           <p className="mb-1 text-xs text-ink-soft">{authorsShort(p.authors)}</p>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-faint">
             {p.year > 0 && <span className="tabular">{p.year}</span>}
            {p.venue && <><span aria-hidden>·</span><span className="truncate font-medium text-ink-soft">{p.venue}</span></>}
            <span aria-hidden>·</span><span className="tabular font-semibold text-ink">{p.citations} citations</span>
            <LevelBadge level={p.level} short />
            {p.duplicateOf && <Badge tone="warn">Duplicate</Badge>}
          </p>
          {p.tags.length > 0 && (
            <ul className="mt-2.5 flex flex-wrap gap-1.5">
              {p.tags.slice(0, 5).map((t) => <li key={t} className="rounded-full bg-sunken px-2.5 py-0.5 font-mono text-[0.68rem] text-ink-soft">#{t}</li>)}
            </ul>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {/* The backend does not score relevance yet; showing "0% match" would claim a measurement that was never made */}
          {p.relevance > 0 && (
            <span className="text-right" title="How closely this matches your idea">
              <span className="tabular flex items-center gap-1 text-sm font-semibold text-ok"><BarChart3 aria-hidden size={14} />{p.relevance}%</span>
              <span className="block text-[0.68rem] text-ink-faint">match</span>
            </span>
          )}
           <button type="button" onClick={() => onSelect(included ? 'candidate' : 'selected')} aria-pressed={included} disabled={unlinked && !!addingPaper}
             className={clsx('inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium disabled:opacity-50',
               included ? 'border-brand/30 bg-brand-soft text-brand' : 'border-line-strong bg-surface text-brand hover:border-brand hover:bg-brand-soft')}>
             {included ? <Check aria-hidden size={14} strokeWidth={3} /> : <Plus aria-hidden size={14} />}
             {included ? 'In comparison' : addingPaper === p.id ? 'Adding…' : 'Add to comparison'}
          </button>
        </div>
      </div>
       {p.abstract && <p ref={abstractRef} id={abstractId}
         className={clsx('mt-2 break-words text-sm leading-relaxed text-ink-soft', !abstractOpen && 'line-clamp-2')}>{p.abstract}</p>}
       {p.abstract && (abstractClipped || abstractOpen) &&
         <button type="button" aria-expanded={abstractOpen} aria-controls={abstractId} onClick={() => setAbstractOpen(!abstractOpen)}
           className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs text-ink-soft hover:underline focus-visible:outline-2 focus-visible:outline-brand">
           {abstractOpen ? 'Show less' : 'Show full abstract'}
           <ChevronDown aria-hidden size={12} className={abstractOpen ? 'rotate-180' : undefined} />
         </button>}
       <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
         {source && <a href={source} target="_blank" rel="noreferrer"
           className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-brand hover:underline">
           Open source <ExternalLink aria-hidden size={12} />
         </a>}
         <CitationGraphButton paper={{ id: p.id, title: p.title, year: p.year || null,
           citationCount: p.citationsKnown === false ? null : p.citations }} onOpen={openCitationGraph} />
         {p.doi && <span className="break-all font-mono text-xs text-ink-soft">DOI: {p.doi}</span>}
       </div>
       {!unlinked && <details className="mt-2 text-sm">
         <summary className={SUMMARY}>Notes and reading status</summary>
         <PaperTools p={p} />
       </details>}
    </li>
  )
}
