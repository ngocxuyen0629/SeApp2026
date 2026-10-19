import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import clsx from 'clsx'
import { Ban, Check, Copy, ExternalLink, RotateCcw, Search, SearchX } from 'lucide-react'
import { useBundle, useProject } from '@/store/project'
import { useToast } from '@/components/Toast'
import type { Paper } from '@/types'
import { authorsShort } from '@/lib/labels'
import { Button, EmptyState, PageHeader } from '@/components/ui'
import { LevelBadge, ReadBadge } from '@/components/badges'

type View = Paper['selection']
const VIEWS: { id: View; label: string; empty: string }[] = [
  { id: 'selected', label: 'Selected', empty: 'No papers selected yet. Pick candidates to include them in the matrix.' },
  { id: 'candidate', label: 'To screen', empty: 'Nothing left to screen. Every search result has been selected or excluded.' },
  { id: 'excluded', label: 'Excluded', empty: 'No excluded papers. Excluded papers stay here so you can restore them.' },
]
const SORTS = {
  relevance: { label: 'Relevance', fn: (a: Paper, b: Paper) => b.relevance - a.relevance },
  year: { label: 'Newest first', fn: (a: Paper, b: Paper) => b.year - a.year },
  citations: { label: 'Most cited', fn: (a: Paper, b: Paper) => b.citations - a.citations },
}
type SortKey = keyof typeof SORTS

export function PapersPage() {
  const b = useBundle()
  const [params, setParams] = useSearchParams()
  const view = (params.get('view') as View) || 'selected'
  const q = params.get('q') ?? ''
  const sort = (params.get('sort') as SortKey) in SORTS ? (params.get('sort') as SortKey) : 'relevance'

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value); else next.delete(key)
    setParams(next, { replace: true })
  }

  const counts = useMemo(() => Object.fromEntries(VIEWS.map((v) => [v.id, b.papers.filter((p) => p.selection === v.id).length])), [b.papers])
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return b.papers
      .filter((p) => p.selection === view)
      .filter((p) => !needle || [p.title, p.venue, ...p.authors, ...p.tags].some((s) => s.toLowerCase().includes(needle)))
      .sort(SORTS[sort].fn)
  }, [b.papers, view, q, sort])

  return (
    <div className="max-w-5xl">
      <PageHeader eyebrow="Step 3 · Find papers" title="Screen papers">
        {b.searchScope.totalRetrieved} results from {b.searchScope.sources.join(', ') || 'no source yet'}.
        Select the papers to read and compare; excluded papers are kept, never deleted.
      </PageHeader>

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-end">
        <div role="group" aria-label="Show papers" className="inline-flex shrink-0 rounded-md border border-line-strong bg-surface p-0.5">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => set('view', v.id === 'selected' ? '' : v.id)}
              className={clsx('h-9 rounded-[5px] px-3 text-sm font-medium transition-colors duration-150',
                view === v.id ? 'bg-brand text-white' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
              {v.label} <span className={clsx('tabular ml-0.5', view === v.id ? 'text-white/80' : 'text-ink-faint')}>{counts[v.id]}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-1 flex-wrap gap-3 md:justify-end">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-ink-soft md:max-w-xs">
            Filter
            <span className="relative">
              <Search aria-hidden size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
              <input type="search" value={q} onChange={(e) => set('q', e.target.value)} placeholder="Title, author, venue or tag"
                className="h-10 w-full rounded-md border border-line-strong bg-surface pl-8 pr-2 text-sm text-ink placeholder:text-ink-faint" />
            </span>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-soft">
            Sort by
            <select value={sort} onChange={(e) => set('sort', e.target.value === 'relevance' ? '' : e.target.value)}
              className="h-10 rounded-md border border-line-strong bg-surface px-2 text-sm text-ink">
              {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
            </select>
          </label>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">{visible.length} papers shown</p>

      {visible.length === 0 ? (
        q ? (
          <EmptyState icon={SearchX} title={`No papers match “${q}”`}
            action={<Button size="sm" icon={RotateCcw} onClick={() => set('q', '')}>Clear filter</Button>}>
            The filter only applies to the “{VIEWS.find((v) => v.id === view)!.label}” list.
          </EmptyState>
        ) : <EmptyState icon={Check} title="Nothing here">{VIEWS.find((v) => v.id === view)!.empty}</EmptyState>
      ) : (
        <ul className="stagger space-y-3">
          {visible.map((p) => <PaperRow key={p.id} paper={p} all={b.papers} />)}
        </ul>
      )}
    </div>
  )
}

function PaperRow({ paper: p, all }: { paper: Paper; all: Paper[] }) {
  const { updatePaper } = useProject()
  const notify = useToast()
  const original = p.duplicateOf ? all.find((x) => x.id === p.duplicateOf) : undefined

  const move = (to: View, message: string) => {
    const from = p.selection
    updatePaper(p.id, { selection: to })
    notify(message, { label: 'Undo', run: () => updatePaper(p.id, { selection: from }) })
  }

  return (
    <li className="rounded-lg border border-line bg-surface p-4 sm:p-5">
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <LevelBadge level={p.level} />
            {p.selection === 'selected' && <ReadBadge status={p.readStatus} />}
            {original && <span className="inline-flex items-center gap-1 text-xs text-ink-soft"><Copy aria-hidden size={12} /> Duplicate</span>}
          </div>
          <h2 className="text-[1.0625rem] leading-snug">
            <Link to={p.id} className="text-ink no-underline hover:text-link hover:underline">{p.title}</Link>
          </h2>
          <p className="mt-0.5 text-sm text-ink-soft">
            {authorsShort(p.authors)} · <span className="tabular">{p.year}</span> · <span className="italic">{p.venue}</span>
          </p>
          {original && (
            <p className="mt-2 rounded-sm bg-sunken px-2 py-1 text-xs text-ink-soft">
              Same study as <Link to={original.id} className="font-medium">{original.title}</Link> — excluded to avoid counting it twice.
            </p>
          )}
          <p className="mt-2 line-clamp-2 text-sm text-ink">{p.abstract}</p>
          {p.tags.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1" aria-label="Tags">
              {p.tags.map((t) => <li key={t} className="rounded-sm border border-line px-1.5 py-0.5 text-xs text-ink-soft">{t}</li>)}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 flex-row items-center justify-between gap-3 border-t border-line pt-3 sm:w-40 sm:flex-col sm:items-stretch sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
          <div className="text-sm">
            <p className="flex items-baseline justify-between gap-2">
              <span className="text-xs text-ink-faint">Relevance</span>
              <span className="tabular font-semibold">{p.relevance}%</span>
            </p>
            <div aria-hidden className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-sunken sm:w-full">
              <div className="h-full rounded-full bg-brand" style={{ width: `${p.relevance}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-ink-faint"><span className="tabular">{p.citations}</span> citations</p>
          </div>
          <div className="flex gap-2 sm:flex-col">
            {p.selection === 'candidate' && <>
              <Button size="sm" variant="primary" icon={Check} onClick={() => move('selected', 'Paper selected')}>Select</Button>
              <Button size="sm" variant="ghost" icon={Ban} onClick={() => move('excluded', 'Paper excluded')}>Exclude</Button>
            </>}
            {p.selection === 'selected' && <>
              <Link to={p.id} className="inline-flex h-8 pointer-coarse:h-11 items-center justify-center gap-1.5 rounded-md bg-brand px-2.5 text-sm font-medium text-white no-underline hover:bg-brand-hover">
                {p.readStatus === 'read' ? 'Review' : p.readStatus === 'reading' ? 'Continue' : 'Read'}
              </Link>
              <Button size="sm" variant="ghost" icon={Ban} onClick={() => move('excluded', 'Paper excluded')}>Exclude</Button>
            </>}
            {p.selection === 'excluded' && (
              <Button size="sm" icon={RotateCcw} onClick={() => move('candidate', 'Paper moved back to screening')}>Restore</Button>
            )}
            <a href={p.url} target="_blank" rel="noreferrer" className="hidden items-center gap-1 text-xs text-ink-soft sm:inline-flex">
              Source <ExternalLink aria-hidden size={12} /><span className="sr-only">(opens in new tab)</span>
            </a>
          </div>
        </div>
      </div>
    </li>
  )
}
