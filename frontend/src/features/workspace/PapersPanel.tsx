import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import clsx from 'clsx'
import { Check, ChevronDown, Download, ExternalLink, History, Loader2, Plus, Sparkles, Table2, Trash2, X } from 'lucide-react'
import { describeError, getSearchBenchmarkEvidence, getSearchStage, linkSearchPaper, listSearches, patchPaper, removePaper, searchOpenAlexPapers, toSearchPaper, type BenchmarkEvidence, type PaperSearchView, type PastSearch, type QueryAttempt } from '@/api/client'
import { Badge } from '@/components/ui'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { LevelBadge } from '@/components/badges'
import { authorsShort, formatDateTime } from '@/lib/labels'
import { MAX_COMPARISON_PAPERS } from '@/lib/comparison'
import { formatSearchQueries, isQuerySet } from '@/lib/searchQueries'
import { downloadText, toBibTeX } from '@/lib/evidence'
import { Search } from 'lucide-react'
import { useProject } from '@/store/project'
import { BenchmarkSuggestionsPanel } from './BenchmarkSuggestionsPanel'
import type { Paper } from '@/types'
import { BenchmarkBaselinePanel } from './BenchmarkBaselinePanel'
import { BenchmarkEvidencePanel } from './BenchmarkEvidencePanel'
import { PaperPdfUpload } from './pdf/PaperPdfUpload'
import { AddPaperByTitle } from './AddPaperByTitle'
import { CitationGraphButton, PaperCitationGraph, type CitationRoot } from './PaperCitationGraph'
import { CARD, Chips, H3, PaperSourceLink, StepProgress, Toolbar, stagger } from './shared'
import { BrandBackdrop } from './BrandPattern'

function PastSearches({ rows, activeId, initialId, busy, onChoose }: {
  rows: PastSearch[]; activeId?: string; initialId?: string; busy: boolean; onChoose: (row: PastSearch) => void
}) {
  const disclosure = useRef<HTMLDetailsElement>(null)
  if (rows.length === 0) return null
  return (
    <details ref={disclosure} className="group shrink-0" onKeyDown={(event) => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.stopPropagation()
        event.currentTarget.open = false
        event.currentTarget.querySelector('summary')?.focus()
      }
    }}>
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-ink-soft hover:border-brand hover:text-brand focus-visible:outline-2 focus-visible:outline-brand [&::-webkit-details-marker]:hidden">
        <History aria-hidden size={14} />Earlier searches · {rows.length}
        <ChevronDown aria-hidden size={13} className="group-open:rotate-180" />
      </summary>
      <ul aria-label="Earlier searches" className="absolute inset-x-0 top-full z-20 mt-2 max-h-[min(22rem,55vh)] max-w-full divide-y divide-line overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1.5 shadow-pop sm:left-auto sm:w-96">
        {rows.map((s) => (
          <li key={s.id} className="py-0.5">
            <button type="button" aria-current={s.id === activeId ? 'true' : undefined}
              disabled={busy || s.status === 'PENDING'} onClick={() => {
                if (disclosure.current) {
                  disclosure.current.open = false
                  disclosure.current.querySelector('summary')?.focus({ preventScroll: true })
                }
                onChoose(s)
              }} aria-label={`View search: ${s.query}`}
              className={clsx('flex w-full items-start gap-2 rounded-lg px-3 py-2.5 text-left hover:bg-sunken focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50',
                s.id === activeId && 'bg-brand-soft')}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink" title={s.query}>{s.query}</span>
                <span className="mt-0.5 block text-xs text-ink-soft">
                  {s.id === initialId ? 'Initial search' : s.provider === 'openalex' ? 'OpenAlex' : s.provider === 'semanticscholar' ? 'Semantic Scholar' : s.provider}
                  {' · '}{s.resultCount} found · {formatDateTime(s.createdAt)}
                </span>
                {s.error && <span className="mt-0.5 block text-xs text-bad">{s.error}</span>}
              </span>
              {s.id === activeId && <Check aria-hidden size={15} className="mt-0.5 shrink-0 text-brand" />}
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}

const SEARCH_VIEWS = [
  { id: 'RANKED', label: 'Reranked', description: 'Final results ranked by relevance and benchmark evidence.' },
  { id: 'VERIFIED', label: 'Verified', description: 'Verified papers in their original search order.' },
  { id: 'SCREENED', label: 'Screened', description: 'Code-confirmed papers and candidates eligible for model review.' },
] as const

const PDF_FAILURE_LABELS: Record<string, string> = {
  blocked: 'The source blocked automatic downloads and no alternative PDF was found.',
  not_pdf: 'The link returned a web page instead of a PDF.',
  too_large: 'The PDF exceeds the 30 MB download limit.',
  timeout: 'The PDF download or search for an alternative timed out.',
  unreadable: 'The PDF had no readable text or could not be matched to this paper.',
  unavailable: 'No downloadable PDF was found.',
}

const isLeaderboardSearch = (search: PastSearch) =>
  search.provider === 'benchmark_leaderboard' || search.provider === 'webarena_leaderboard'

function SearchQueries({ search }: { search: PastSearch }) {
  const attempts = search.queryAttempts
  if (!attempts) {
    return <p className="mb-3 break-words text-xs text-ink-soft">Saved query <code>{search.query}</code></p>
  }
  if (!attempts.length) return <p className="mb-3 text-xs text-ink-soft">No queries ran.</p>

  const groups = new Map<string, QueryAttempt[]>()
  for (const attempt of attempts) {
    const group = groups.get(attempt.query) ?? []
    group.push(attempt)
    groups.set(attempt.query, group)
  }
  const statuses = { results: '', empty: ' · No results', error: ' · Failed', cached: ' · Cached' }

  return (
    <details className="mb-3 rounded-lg border border-line px-3 py-2" open>
      <summary className="cursor-pointer text-sm font-medium text-ink">Queries used</summary>
      <ul aria-label="Queries used" className="mt-2 space-y-2">
        {[...groups].map(([query, sources]) => (
          <li key={query} className="min-w-0">
            <code className="block whitespace-pre-wrap break-words text-xs text-ink">{query || 'Filter only'}</code>
            {sources.map((attempt, i) => (
              <p key={i} className="break-words text-xs text-ink-soft">
                {attempt.provider === 'semanticscholar' ? 'Semantic Scholar' : 'OpenAlex'}{statuses[attempt.status]}
                {Object.values(attempt.filters).length > 0 && ` · ${Object.values(attempt.filters).join(' · ')}`}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </details>
  )
}

function SearchStages({ search, projectPapers, includeNew, sortBy, openCitationGraph }: {
  search: PastSearch
  projectPapers: Paper[]; includeNew: boolean; sortBy: SortBy
  openCitationGraph: (paper: CitationRoot) => void
}) {
  const { bundle, refresh, updatePaper, retryAutomaticSearch, thinking } = useProject()
  const [chosenBenchmark, setChosenBenchmark] = useState<{ searchId: string; benchmark: string }>()
  const [view, setView] = useState<PaperSearchView>('RANKED')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const leaderboard = isLeaderboardSearch(search)
  const metadataSearch = !search.benchmarkSearch && !search.pdfScreened && !leaderboard
  const activeView = search.pdfScreened || leaderboard ? 'SCREENED' : metadataSearch ? 'RANKED' : view
  const running = search.status === 'RUNNING' || search.status === 'PENDING'
  const key = search.id
  const [data, setData] = useState<({ key: string; view: PaperSearchView; error?: string } & Awaited<ReturnType<typeof getSearchStage>>) | null>(null)
  const [evidence, setEvidence] = useState<{ key: string; rows: BenchmarkEvidence[]; error?: string } | null>(null)
  const selectedData = data?.key === key ? data : null
  const current = selectedData?.view === activeView ? selectedData : null
  const baselines = selectedData?.benchmarkBaselines
  const hasSavedBenchmarks = !metadataSearch && !search.pdfScreened && !leaderboard && Boolean(search.benchmarks?.length)
  const benchmarks = [...new Set([...(search.benchmarks ?? []), ...(baselines?.map((item) => item.benchmark) ?? [])])]
  const benchmark = benchmarks.find((name) => chosenBenchmark?.searchId === key && chosenBenchmark.benchmark === name)
    ?? baselines?.find((item) => item.results.length > 0)?.benchmark ?? benchmarks[0]
  const benchmarkBaselines = baselines?.filter((item) => item.benchmark === benchmark)
  const linked = new Set(bundle!.papers.map((paper) => paper.id))
  const selected = new Set(bundle!.papers.filter((paper) => paper.selection === 'selected').map((paper) => paper.id))
  const selectionFull = selected.size >= MAX_COMPARISON_PAPERS

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function load() {
      try {
        const result = await getSearchStage(key, activeView)
        if (active) setData({ key, view: activeView, ...result })
      } catch (err) {
        if (active) setData((previous) => {
          if (previous?.key === key && previous.view === activeView) return { ...previous, error: describeError(err) }
          return { key, view: activeView, papers: [], status: undefined, error: describeError(err),
            benchmarkBaselines: previous?.key === key ? previous.benchmarkBaselines : undefined,
            leaderboardEntries: previous?.key === key ? previous.leaderboardEntries : undefined }
        })
      } finally {
        if (active && running) timer = setTimeout(() => void load(), 3000)
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [key, activeView, running])

  useEffect(() => {
    if (!hasSavedBenchmarks) return
    let active = true
    getSearchBenchmarkEvidence(key)
      .then((rows) => { if (active) setEvidence({ key, rows }) })
      .catch(() => { if (active) setEvidence({ key, rows: [], error: 'Could not load benchmark evidence.' }) })
    return () => { active = false }
  }, [key, hasSavedBenchmarks])

  const select = async (id: string) => {
    if (busy !== null || selectionFull) return
    setError(null)
    setBusy(id)
    const projectId = bundle!.project.id
    let saved = false
    try {
      await linkSearchPaper(projectId, id)
      saved = true
      await patchPaper(projectId, id, { selection: 'selected' })
      await refresh()
    } catch (err) {
      setError(describeError(err))
      if (saved) await refresh().catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  const unreadable = current?.papers.filter((paper) => paper.pdfFailure) ?? []
  const visible = current?.papers.filter((paper) => !paper.pdfFailure) ?? []
  const benchmarkEvidence = evidence?.key === key ? evidence.rows.filter((row) => row.benchmark === benchmark) : []
  const papersById = new Map(projectPapers.map((paper) => [paper.id, paper]))
  const byTitle = new Map(bundle!.papers.map((paper) => [paperTitleKey(paper.title), paper.id]))
  const merged = new Map<string, Paper>()
  if (metadataSearch) {
    for (const paper of visible) {
      const title = paperTitleKey(paper.title)
      const saved = papersById.get(paper.id) ?? papersById.get(byTitle.get(title) ?? '')
      if (saved) merged.set(saved.id, saved)
      else if (includeNew && !linked.has(paper.id) && !byTitle.has(title)) {
        merged.set(paper.id, toSearchPaper(paper))
        byTitle.set(title, paper.id)
      }
    }
  }
  const resultPapers = [...merged.values()]
  if (sortBy !== 'rank') resultPapers.sort(paperOrder(sortBy))
  return (
    <>
     <section aria-label="Search results by stage">
       {!metadataSearch && <div className="mb-3 flex flex-wrap items-center gap-x-3 border-b border-line">
         {search.pdfScreened || leaderboard ? <h3 className="py-2 font-sans text-sm font-semibold">
          {leaderboard ? 'Leaderboard' : 'Benchmark evidence'} · {search.query}
        </h3>
           : <div className="flex flex-wrap gap-x-2" role="group" aria-label="Search result stage">
          {SEARCH_VIEWS.map(({ id, label, description }) => (
            <button key={id} type="button" aria-pressed={view === id} aria-description={description} title={description}
              onClick={() => setView(id)} className={clsx(
                '-mb-px min-h-11 whitespace-nowrap border-b-2 px-2.5 text-sm font-medium focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-brand',
                view === id ? 'border-brand text-ink' : 'border-transparent text-ink-soft hover:text-ink',
              )}>{label}</button>
          ))}
        </div>}
        {benchmarks.length > 1 && (
          <select aria-label="Choose benchmark evidence to view" value={benchmark}
            onChange={(event) => setChosenBenchmark({ searchId: key, benchmark: event.target.value })}
            className="my-1 min-h-11 max-w-full rounded-md border border-line bg-surface px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brand sm:max-w-56">
            {benchmarks.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        )}
       </div>}
      {search.status === 'FAILED' && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-bad" role="status">
        <span>{search.error || 'Search interrupted. Saved results are still available.'}</span>
        {search.afterClarification && <button type="button" onClick={() => void retryAutomaticSearch()}
          disabled={thinking} className="min-h-11 px-2 font-medium text-brand underline disabled:opacity-50">Retry search</button>}
      </div>}
      {benchmarkBaselines && <BenchmarkBaselinePanel key={`${key}:${benchmark}`} snapshots={benchmarkBaselines}
        benchmark={benchmark} running={running} />}
      {!current && <p role="status" className="mt-3 text-sm text-ink-soft">Loading papers…</p>}
      {(current?.error || error) && <p role="alert" className="mt-3 text-sm text-bad">{current?.error || error}</p>}
      {current && (!current.error || current.papers.length > 0) && <>
         {!metadataSearch && visible.length === 0 && search.status !== 'FAILED' && <p className="py-3 text-sm text-ink-soft">
          {running ? 'Looking for papers…' : leaderboard ? `No matching papers found on the ${search.query} leaderboard.` : 'No papers in this view.'}
        </p>}
        {!metadataSearch && <ol aria-label="Search results" className="max-h-[32rem] divide-y divide-line overflow-y-auto">
          {visible.map((paper) => <li key={paper.id} className="flex items-start justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink">{paper.title}</p>
              <p className="mt-0.5 text-xs text-ink-soft">{[authorsShort(paper.authors), paper.publicationYear, paper.publicationVenue].filter(Boolean).join(' · ')}</p>
              {paper.fullTextSource === 'paperswithcode_markdown' && <Badge className="mt-1">Papers with Code</Badge>}
              {paper.fullTextSource === 'abstract_only' && <Badge tone="warn" className="mt-1">Abstract only</Badge>}
              {paper.fullTextSource === 'unavailable' && <Badge tone="warn" className="mt-1">Full text unavailable</Badge>}
              {paper.abstractText && <details className="mt-1 text-xs text-ink-soft"><summary className="cursor-pointer">Abstract</summary><p className="mt-1">{paper.abstractText}</p></details>}
              {paper.leaderboardEvidence && <div className="mt-1 text-xs text-ink-soft">
                <Badge>{paper.leaderboardEvidence.relation === 'reference'
                  ? 'Reference paper · from leaderboard' : 'Leaderboard evidence'}</Badge>
                <p className="mt-1">{paper.leaderboardEvidence.entry}</p>
                <div className="mt-1 flex flex-wrap gap-3">
                  {/^https?:\/\//i.test(paper.leaderboardEvidence.paperUrl) && <a href={paper.leaderboardEvidence.paperUrl}
                    target="_blank" rel="noreferrer" className="text-brand underline">Open paper</a>}
                  {/^https?:\/\//i.test(paper.leaderboardEvidence.sourceUrl) && <a href={paper.leaderboardEvidence.sourceUrl}
                    target="_blank" rel="noreferrer" className="text-brand underline">Open leaderboard source</a>}
                </div>
              </div>}
              {paper.pdfEvidence?.excerpt && <details className="mt-1 text-xs text-ink-soft">
                 <summary className="cursor-pointer">
                   {paper.fullTextSource === 'paperswithcode_markdown' ? 'Benchmark evidence in Papers with Code' : 'Benchmark evidence in PDF'}
                 </summary>
                <blockquote className="mt-1 whitespace-pre-line">{paper.pdfEvidence.excerpt}</blockquote>
                {/^https?:\/\//i.test(paper.pdfEvidence.url) && <a
                  href={paper.pdfEvidence.page ? `${paper.pdfEvidence.url.split('#')[0]}#page=${paper.pdfEvidence.page}` : paper.pdfEvidence.url}
                  target="_blank" rel="noreferrer" className="text-brand underline">
                   {paper.fullTextSource === 'paperswithcode_markdown' ? 'Open Markdown'
                     : paper.pdfEvidence.page ? `PDF · Page ${paper.pdfEvidence.page}` : 'Open PDF'}
                </a>}
              </details>}
               <div className="mt-1 flex flex-wrap items-center gap-x-3">
                 {paper.sourceUrl && /^https?:\/\//i.test(paper.sourceUrl) && <a href={paper.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-brand">Open source <ExternalLink aria-hidden size={11} /></a>}
                 <CitationGraphButton paper={{ id: paper.id, title: paper.title, year: paper.publicationYear,
                   citationCount: paper.citationCount }} onOpen={openCitationGraph} />
               </div>
            </div>
            <button type="button" aria-label={`${selected.has(paper.id) ? 'Remove' : 'Add'} ${paper.title} ${selected.has(paper.id) ? 'from' : 'to'} comparison`}
              aria-pressed={selected.has(paper.id)} disabled={busy !== null || (selectionFull && !selected.has(paper.id))}
              onClick={() => linked.has(paper.id)
                ? updatePaper(paper.id, { selection: selected.has(paper.id) ? 'candidate' : 'selected' })
                : void select(paper.id)}
              className="shrink-0 rounded-lg border border-line-strong px-2.5 py-1.5 text-xs font-medium text-ink hover:border-brand disabled:opacity-50">
              {selected.has(paper.id) ? 'In comparison' : busy === paper.id ? 'Adding…' : 'Add to comparison'}
            </button>
          </li>)}
        </ol>}
        {!!current.leaderboardEntries?.length && <details className="mt-3 rounded-lg border border-line bg-surface p-3">
          <summary className="cursor-pointer text-sm font-medium">Leaderboard entries · {current.leaderboardEntries.length}</summary>
          {current.leaderboardEntries.length === 100 && <p className="mt-2 text-xs text-ink-soft">Showing up to 100 entries from the public source.</p>}
          <ul className="mt-2 max-h-64 divide-y divide-line overflow-y-auto text-xs text-ink-soft">
            {current.leaderboardEntries.map((entry, index) => <li key={`${entry.sourceUrl}:${index}`} className="py-2">
              <span className="font-medium text-ink">{entry.entry}</span>
              {!entry.evaluationPaperUrl && <p>{entry.paperFiltered
                ? 'No evaluation papers matched the date filter.' : 'The paper for this evaluation could not be verified.'}</p>}
              <div className="mt-1 flex flex-wrap gap-3">
                {/^https?:\/\//i.test(entry.sourceUrl) && <a href={entry.sourceUrl} target="_blank"
                  rel="noreferrer" className="text-brand underline">Open source entry</a>}
                {entry.evaluationPaperUrl && /^https?:\/\//i.test(entry.evaluationPaperUrl) && <a href={entry.evaluationPaperUrl}
                  target="_blank" rel="noreferrer" className="text-brand underline">Evaluation paper</a>}
                {entry.referencePaperUrl && /^https?:\/\//i.test(entry.referencePaperUrl) && <a href={entry.referencePaperUrl}
                  target="_blank" rel="noreferrer" className="text-brand underline">Reference paper</a>}
              </div>
            </li>)}
          </ul>
        </details>}
        {unreadable.length > 0 && <details className="mt-3 rounded-lg border border-line bg-surface p-3">
          <summary className="cursor-pointer text-sm font-medium">Unreadable PDFs · {unreadable.length}</summary>
          <ul className="mt-2 space-y-2 text-xs text-ink-soft">
            {unreadable.map((paper) => <li key={paper.id}>
              <span className="font-medium text-ink">{paper.title}</span>
              <p>{PDF_FAILURE_LABELS[paper.pdfFailure!] ?? PDF_FAILURE_LABELS.unavailable}</p>
              {paper.sourceUrl && /^https?:\/\//i.test(paper.sourceUrl) && <a href={paper.sourceUrl} target="_blank"
                rel="noreferrer" className="text-brand underline">Open source</a>}
            </li>)}
          </ul>
          <p className="mt-2 text-xs text-ink-soft">Use Upload PDF if you have a copy of the paper.</p>
        </details>}
      </>}
      {baselines === undefined && evidence?.key === key && evidence.error && <p role="alert" className="mt-3 text-sm text-bad">{evidence.error}</p>}
      {baselines === undefined && benchmarkEvidence.length > 0 && <section aria-label="Search benchmark evidence" className="mt-3 rounded-xl border border-line bg-surface p-3">
        <h3 className="font-sans text-sm font-semibold text-ink">Search benchmark evidence</h3>
        {benchmarkEvidence.map((snapshot, index) => <BenchmarkEvidencePanel key={index} evidence={snapshot} />)}
      </section>}
    </section>
     {metadataSearch && current && <PaperList papers={resultPapers} selectionFull={selectionFull}
       search={{ linked, busy, select }} openCitationGraph={openCitationGraph} />}
    </>
  )
}

type Which = 'all' | 'included' | 'unselected'
type SortBy = 'rank' | 'year' | 'citations'

const paperOrder = (sortBy: Exclude<SortBy, 'rank'>) =>
  sortBy === 'year' ? (a: Paper, b: Paper) => b.year - a.year
    : (a: Paper, b: Paper) => b.citations - a.citations
function savedSearchText(search: PastSearch): string {
  if (isQuerySet(search.query)) return search.query
  const byIndex = new Map<number, string>()
  for (const attempt of search.queryAttempts ?? []) {
    if (attempt.query.trim() && (!byIndex.has(attempt.index) || attempt.status === 'results' || attempt.status === 'cached')) {
      byIndex.set(attempt.index, attempt.query)
    }
  }
  const queries = [...byIndex.entries()].sort(([a], [b]) => a - b).map(([, query]) => query)
  return queries.length > 1 ? formatSearchQueries(queries) : search.query
}

const paperTitleKey = (title: string) => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

export function PapersPanel({ onAsk, onCompare = () => onAsk('Compare methods') }: {
  onAsk: (text: string) => void
  onCompare?: () => void
}) {
  const { bundle, updatePaper, thinking, refresh, profilePaperSearch } = useProject()
  const b = bundle!
  const [which, setWhich] = useState<Which>('all')
  const [draftQuery, setPaperQuery] = useState<string>()
  const [searchBenchmark, setSearchBenchmark] = useState<string>()
  const [paperSearchBusy, setPaperSearchBusy] = useState(false)
  const [paperSearchError, setPaperSearchError] = useState('')
  const paperSearchRequest = useRef<symbol | null>(null)
  const paperSearchInput = useRef<HTMLTextAreaElement>(null)
  const [sortBy, setSortBy] = useState<SortBy>('rank')
  const [history, setHistory] = useState<{ projectId: string; rows: PastSearch[] } | null>(null)
  const [preferredSearchId, setPreferredSearchId] = useState<string>()
  const [findOpen, setFindOpen] = useState(false)
  const [citationRoot, setCitationRoot] = useState<CitationRoot | null>(null)
  const findId = useId()
  const resultsHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => () => { paperSearchRequest.current = null }, [])
  const projectId = b.project.id
  const searches = history?.projectId === projectId ? history.rows : []
  const activeSearch = searches.some((search) => search.status === 'RUNNING' || search.status === 'PENDING')
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let requestedRunFound = !preferredSearchId
    async function load() {
      try {
        const rows = await listSearches(projectId)
        if (active) {
          requestedRunFound ||= rows.some((search) => search.id === preferredSearchId)
          setHistory({ projectId, rows })
          if (activeSearch && !rows.some((search) => search.status === 'RUNNING' || search.status === 'PENDING')) {
            void refresh()
          }
        }
      } catch { /* keep saved searches visible during a transient refresh failure */ }
      if (active && (thinking || activeSearch || !requestedRunFound)) timer = setTimeout(() => void load(), 3000)
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, thinking, b.papers.length, activeSearch, preferredSearchId, refresh])
  const staged = searches.filter((search) => search.status !== 'PENDING' || search.pdfScreened)
  // Older projects did not flag the original discovery run.
  const initialRun = staged.find((search) => search.afterClarification) ?? [...staged].reverse().find(
    (search) => search.status === 'COMPLETED' && !search.benchmarkSearch && !search.pdfScreened && !isLeaderboardSearch(search),
  )
  const activeRun = staged.find((search) => search.id === preferredSearchId)
    ?? initialRun ?? staged[0]
  const profileQueries = b.clarification?.keywordState !== 'STALE' && b.clarification?.keywordState !== 'MISSING'
    ? b.clarification?.searchQueries : undefined
  const profileText = profileQueries?.length ? formatSearchQueries(profileQueries) : b.clarification?.searchQuery
  const paperQuery = draftQuery ?? (activeRun ? savedSearchText(activeRun) : b.profileMeta?.searchReady ? profileText : '') ?? ''
  const searchBusy = paperSearchBusy || thinking
  useEffect(() => {
    if (!profilePaperSearch) return
    setPaperQuery(profilePaperSearch.query)
    setSearchBenchmark(undefined)
    setPaperSearchError('')
    if (profilePaperSearch.id) setPreferredSearchId(profilePaperSearch.id)
  }, [profilePaperSearch])
  const preferredRunReady = staged.some((search) => search.id === preferredSearchId)
  useEffect(() => {
    if (preferredRunReady) resultsHeading.current?.focus()
  }, [preferredRunReady, preferredSearchId])
  const chooseBenchmarkQuery = (query: string, benchmark: string) => {
    setPaperQuery(query)
    setSearchBenchmark(benchmark)
    setPaperSearchError('')
    setFindOpen(false)
    paperSearchInput.current?.focus()
  }
  const chooseEarlierSearch = (search: PastSearch) => {
    setPaperQuery(savedSearchText(search))
    setSearchBenchmark(search.provider === 'openalex' && search.benchmarks?.length === 1 ? search.benchmarks[0] : undefined)
    setPaperSearchError('')
    setPreferredSearchId(search.id)
  }
  const submitPaperSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const query = paperQuery.trim()
    if (!query || searchBusy || paperSearchRequest.current) return
    const request = Symbol()
    paperSearchRequest.current = request
    setPaperSearchBusy(true)
    setPaperSearchError('')
    try {
      const result = await searchOpenAlexPapers(projectId, query, searchBenchmark)
      if (paperSearchRequest.current !== request) return
      setPreferredSearchId(result.id)
    } catch (error) {
      if (paperSearchRequest.current === request) setPaperSearchError(describeError(error))
    } finally {
      if (paperSearchRequest.current === request) {
        paperSearchRequest.current = null
        setPaperSearchBusy(false)
      }
    }
  }
  const papers = (sortBy === 'rank' ? b.papers : [...b.papers].sort(paperOrder(sortBy)))
    .filter((p) => which === 'all' || (which === 'included' ? p.selection === 'selected' : p.selection !== 'selected'))
  const bag = b.papers.filter((p) => p.selection === 'selected')
  const included = bag.length
  const selectionFull = included >= MAX_COMPARISON_PAPERS
  return (
      <div className="@container">
        <div className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_17rem]">
          <aside aria-label="Papers to compare" className="@3xl:order-2">
            <div className="rounded-xl border border-line bg-surface p-4 @3xl:sticky @3xl:top-0">
              <h3 className="font-sans text-sm font-semibold tracking-normal text-ink">Papers to compare</h3>
              {!included && <p className="mt-3 text-xs text-ink-soft">Select papers to compare.</p>}
              {selectionFull && <p role="status" className="mt-3 text-xs text-ink-soft">
                Compare up to {MAX_COMPARISON_PAPERS} papers. Remove one before adding another.
              </p>}
              {bag.length > 0 && (
                <ul className="mt-3 max-h-56 space-y-1 overflow-y-auto border-t border-line pt-3">
                  {bag.map((p) => (
                    <li key={p.id} className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs text-ink hover:bg-sunken">
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 font-medium">{p.title}</span>
                        <span className="text-ink-faint">{[p.authors.length ? authorsShort(p.authors) : '', p.year || ''].filter(Boolean).join(' · ')}</span>
                      </span>
                      <button type="button" aria-label={`Remove ${p.title} from comparison`} title="Remove from comparison" onClick={() => updatePaper(p.id, { selection: 'candidate' })}
                        className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-ink-faint hover:bg-bad-bg hover:text-bad"><X aria-hidden size={13} /></button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-3 space-y-2">
                <button type="button" onClick={onCompare} disabled={!included || thinking}
                  className="btn-aurora flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold disabled:opacity-40">
                  {thinking ? <Loader2 aria-hidden size={15} className="animate-spin" /> : <Table2 aria-hidden size={15} />}
                  {included ? `Compare ${included} ${included === 1 ? 'paper' : 'papers'}` : 'Compare papers'}
                </button>
                <button type="button" onClick={() => downloadText('papers.bib', toBibTeX(bag), 'text/plain')} disabled={included === 0}
                  className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface text-sm font-medium text-ink transition-colors hover:border-brand hover:text-brand disabled:opacity-40">
                  <Download aria-hidden size={14} />Export BibTeX
                </button>
              </div>
            </div>
          </aside>
           <div className="min-w-0">
             <section aria-label="Literature discovery" className="relative isolate mb-4 rounded-xl bg-brand p-3 text-white sm:p-4">
               <BrandBackdrop variant="papers" />
               <h2 className="mb-2 font-sans text-base font-semibold tracking-normal text-white">Search papers</h2>
               <form onSubmit={(event) => void submitPaperSearch(event)} className="flex min-w-0 items-center gap-2">
           <textarea ref={paperSearchInput} role="searchbox" aria-label="Search papers" value={paperQuery}
             rows={Math.min(4, Math.max(isQuerySet(paperQuery) ? 2 : 1, paperQuery.split('\n').length))}
             onKeyDown={(event) => {
               if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                 event.preventDefault()
                 event.currentTarget.form?.requestSubmit()
               }
             }}
             onChange={(event) => {
               const value = event.target.value
               setPaperQuery(value)
               if (searchBenchmark && (isQuerySet(value) || !value.toLowerCase().includes(searchBenchmark.toLowerCase()))) setSearchBenchmark(undefined)
               setPaperSearchError('')
                }} placeholder='Title, keywords or Q1 "..." Q2 "..."' maxLength={2000} readOnly={searchBusy}
              className="min-h-11 max-h-48 min-w-0 flex-1 resize-y [field-sizing:content] rounded-lg border border-line bg-surface px-3 py-2.5 text-sm leading-5 text-ink outline-none focus:border-brand focus:ring-1 focus:ring-brand" />
             <button type="submit" aria-label={isQuerySet(paperQuery) ? "Search queries" : "Search OpenAlex"} disabled={searchBusy || !paperQuery.trim()}
              className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg bg-surface px-3 text-sm font-semibold text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50 sm:px-4">
               {searchBusy ? <Loader2 aria-hidden size={15} className="animate-spin" /> : <Search aria-hidden size={15} />}
              Search
            </button>
          </form>
               <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                 {b.profileMeta?.status === 'CLARIFIED' &&
                   <button type="button" aria-controls={findId} aria-expanded={findOpen} onClick={() => setFindOpen(!findOpen)}
                     className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-medium text-white hover:underline focus-visible:outline-2 focus-visible:outline-white">
                     <Sparkles aria-hidden size={15} />Benchmark suggestions
                   </button>}
                  <PaperPdfUpload key={projectId} projectId={projectId} onUploaded={refresh} selectionFull={selectionFull} />
                  <AddPaperByTitle key={`title:${projectId}`} projectId={projectId} papers={b.papers}
                    disabled={selectionFull || thinking} refresh={refresh} />
               </div>
                 <div id={findId} hidden={!findOpen} className="mt-2 rounded-lg bg-surface p-3 text-ink">
                 {b.profileMeta?.status === 'CLARIFIED' &&
                   <BenchmarkSuggestionsPanel key={`${projectId}:${b.profileMeta.version}`} projectId={projectId}
                     paperSearchBusy={paperSearchBusy} onChooseQuery={chooseBenchmarkQuery} />}
               </div>
                {paperSearchBusy && <StepProgress label="Paper search progress" steps={['Searching OpenAlex…']} running
                  className="mt-2 text-sm [&_[role=status]]:text-white [&_[role=status]_span]:bg-white" />}
               {paperSearchError && <p role="alert" className="mt-2 rounded-lg bg-bad-bg p-2 text-sm text-bad">{paperSearchError}</p>}
             </section>
        <Toolbar>
         <Chips<Which> label="Show papers" value={which} onChange={setWhich} options={[
            { id: 'all', label: 'All', count: staged.length > 0 ? undefined : b.papers.length },
            { id: 'included', label: 'In comparison', count: included },
            { id: 'unselected', label: 'Not selected' },
         ]} />
        <label className="flex items-center gap-1.5 text-xs text-ink-soft">
          <span>Sort by</span>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} className="h-8 rounded-lg border border-line-strong bg-surface px-2 text-xs text-ink outline-none focus:border-brand">
            <option value="rank">Best match</option><option value="year">Newest</option><option value="citations">Most cited</option>
          </select>
        </label>
       </Toolbar>
         {searches.length > 0 && <section aria-label="Papers and search history" className="mb-3">
           <div className="relative mb-3 flex flex-wrap items-center justify-between gap-2">
             <div className="flex flex-wrap items-baseline gap-x-2">
                <h2 ref={resultsHeading} tabIndex={-1} className="font-sans text-base font-semibold tracking-normal text-ink">Search results</h2>
               {activeRun?.status === 'COMPLETED' && <span className="text-xs tabular text-ink-soft">{activeRun.resultCount} found</span>}
             </div>
             <PastSearches rows={searches} activeId={activeRun?.id} initialId={initialRun?.id}
               busy={paperSearchBusy} onChoose={chooseEarlierSearch} />
           </div>
           {activeRun && <SearchQueries key={activeRun.id} search={activeRun} />}
           {activeRun && <SearchStages key={`search-${preferredSearchId ?? projectId}`} search={activeRun}
             projectPapers={papers} includeNew={which !== 'included'} sortBy={sortBy}
             openCitationGraph={setCitationRoot} />}
        </section>}
         {staged.length === 0 && <PaperList papers={papers} selectionFull={selectionFull} openCitationGraph={setCitationRoot} />}
         </div>
         <PaperCitationGraph key={projectId} projectId={projectId} paper={citationRoot} onClose={() => setCitationRoot(null)} />
       </div>
      </div>
  )
}

function RemovePaperButton({ p }: { p: Paper }) {
  const { bundle, refresh } = useProject()
  const projectId = bundle!.project.id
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
    <>
      <button type="button" onClick={() => { setRemoveError(null); setConfirming(true) }}
        aria-label={`Remove ${p.title} from the project`} title="Remove paper"
        className="ml-auto inline-flex size-8 items-center justify-center rounded-sm text-ink-soft hover:bg-bad-bg hover:text-bad focus-visible:outline-2 focus-visible:outline-brand">
        <Trash2 aria-hidden size={14} />
      </button>
      {removeError && <p role="alert" className="basis-full text-xs text-bad">Could not remove this paper. {removeError}</p>}
      {confirming && (
        <ConfirmDialog title="Remove this paper from the project?" confirmLabel={removing ? 'Removing…' : 'Remove paper'} busy={removing}
          onConfirm={() => void remove()} onCancel={cancelRemove}>
          <p>“{p.title}” will be deleted from this project.</p>
           {p.selection === 'selected' && <p className="mt-2">To keep it in the project but leave it out of Compare, click In comparison to undo the selection.</p>}
        </ConfirmDialog>
      )}
    </>
  )
}

function PaperList({ papers, search, selectionFull, openCitationGraph }: {
  papers: Paper[]
  search?: { linked: Set<string>; busy: string | null; select: (id: string) => Promise<void> }
  selectionFull: boolean
  openCitationGraph: (paper: CitationRoot) => void
}) {
  const { updatePaper } = useProject()
  return <>
    {papers.length === 0 && <p className="rounded-xl border border-dashed border-line-strong bg-surface px-4 py-6 text-center text-sm text-ink-soft">No paper matches.</p>}
    <ul aria-label="Papers" className="space-y-2.5">
      {papers.map((paper, i) => <PaperCard key={paper.id} i={i} p={paper} openCitationGraph={openCitationGraph} selectionFull={selectionFull}
        searchCandidate={search && !search.linked.has(paper.id)
          ? { select: () => void search.select(paper.id), busy: search.busy !== null, selecting: search.busy === paper.id }
          : undefined}
        onSelect={(selection) => updatePaper(paper.id, { selection })} />)}
    </ul>
  </>
}

function PaperCard({ p, i, onSelect, searchCandidate, selectionFull, openCitationGraph }: {
  p: Paper; i: number; onSelect: (s: Paper['selection']) => void
  searchCandidate?: { select: () => void; busy: boolean; selecting: boolean }
  selectionFull: boolean
  openCitationGraph: (paper: CitationRoot) => void
}) {
  const included = p.selection === 'selected'
  const abstractId = useId()
  const abstractRef = useRef<HTMLParagraphElement>(null)
  const [abstractOpen, setAbstractOpen] = useState(false)
  const [abstractClipped, setAbstractClipped] = useState(false)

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
          <h3 className={clsx(H3, 'mb-1 break-words text-sm text-ink')}>{p.title}</h3>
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
              {p.tags.slice(0, 5).map((t) => <li key={t} className="rounded-full bg-sunken px-2.5 py-0.5 font-mono text-xs text-ink-soft">#{t}</li>)}
            </ul>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {searchCandidate ? <button type="button" onClick={searchCandidate.select} disabled={searchCandidate.busy || selectionFull}
            aria-label={`Add ${p.title} to comparison`} aria-pressed={false}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-brand hover:border-brand hover:bg-brand-soft disabled:opacity-50">
            {searchCandidate.selecting ? <Loader2 aria-hidden size={14} className="animate-spin" /> : <Plus aria-hidden size={14} />}
            {searchCandidate.selecting ? 'Adding…' : 'Add to comparison'}
          </button> :
          <button type="button" onClick={() => onSelect(included ? 'candidate' : 'selected')} aria-pressed={included}
            disabled={selectionFull && !included}
            className={clsx('inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium disabled:opacity-50',
              included ? 'border-brand/30 bg-brand-soft text-brand' : 'border-line-strong bg-surface text-brand hover:border-brand hover:bg-brand-soft')}>
            {included ? <Check aria-hidden size={14} strokeWidth={3} /> : <Plus aria-hidden size={14} />}
            {included ? 'In comparison' : 'Add to comparison'}
          </button>
          }
        </div>
      </div>
      {p.abstract && <p ref={abstractRef} id={abstractId}
        className={clsx('mt-2 break-words text-sm leading-relaxed text-ink-soft', !abstractOpen && 'line-clamp-2')}>
        {p.abstract}
      </p>}
      {p.abstract && (abstractClipped || abstractOpen) &&
        <button type="button" aria-expanded={abstractOpen} aria-controls={abstractId}
          onClick={() => setAbstractOpen(!abstractOpen)}
          className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs text-ink-soft hover:underline focus-visible:outline-2 focus-visible:outline-brand">
          {abstractOpen ? 'Show less' : 'Show full abstract'}
          <ChevronDown aria-hidden size={12} className={abstractOpen ? 'rotate-180' : undefined} />
        </button>}
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
           <PaperSourceLink url={p.url} />
          <CitationGraphButton paper={{ id: p.id, title: p.title, year: p.year || null,
            citationCount: p.citationsKnown === false ? null : p.citations }} onOpen={openCitationGraph} />
           {p.doi && <span className="break-all font-mono text-xs text-ink-soft">DOI: {p.doi}</span>}
           {!searchCandidate && <RemovePaperButton p={p} />}
         </div>
    </li>
  )
}
