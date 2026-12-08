import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowLeft, Download, FileJson, FolderOpen, MapPin, Quote, Search, ShieldCheck } from 'lucide-react'
import { loadMissingEvidence } from '@/api/client'
import { useProject } from '@/store/project'
import { Badge } from '@/components/ui'
import { VERIFICATION, authorsShort } from '@/lib/labels'
import { KIND_LABEL, downloadText, evidencePack, evidenceStats, filterEvidence, toBibTeX, type EvidenceFilter } from '@/lib/evidence'
import type { Evidence, Paper } from '@/types'
import { useDocumentTitle } from '@/lib/useDocumentTitle'
import { ProjectLoadError, Stat } from './shared'
import { EvidenceSourceLink } from './EvidenceCitation'

const card = 'rounded-xl border border-line bg-surface'

/** The old standalone address now opens the Evidence & history view of the project. */
export function EvidencePage() {
  const { projectId = '' } = useParams()
  return <Navigate to={`/projects/${projectId}?tab=evidence`} replace />
}

/** Evidence library and an export for reviewers; the project's history lives in Activity. All of it is read from the project, nothing is estimated.
 * `embedded`: shown as a view of the project page, which owns the browser title and the way back. */
export function EvidenceView({ embedded = false }: { embedded?: boolean }) {
  const { status, loadError, reload, bundle } = useProject()
  const [filter, setFilter] = useState<EvidenceFilter>({ query: '', kind: 'all', verification: 'all' })
  useDocumentTitle(embedded ? null : status === 'error' ? 'Project could not be loaded — Scholia'
    : status === 'missing' ? 'Project not found — Scholia'
      : bundle ? `Evidence · ${bundle.project.title} — Scholia` : 'Loading evidence — Scholia')

  // Quotes the server holds beyond those in the loaded analyses (e.g. ones that only back a gap) are added in
  const [extra, setExtra] = useState<Evidence[]>([])
  const localIds = bundle?.evidence.map((e) => e.id).join(',') ?? ''
  const projectId = bundle?.project.id
  useEffect(() => {
    if (!projectId) return
    let live = true
    loadMissingEvidence(projectId, localIds ? localIds.split(',') : []).then((x) => { if (live) setExtra(x) }).catch(() => { if (live) setExtra([]) })
    return () => { live = false }
  }, [projectId, localIds])
  const data = useMemo(() => (bundle ? { ...bundle, evidence: [...bundle.evidence, ...extra] } : null), [bundle, extra])

  const stats = useMemo(() => (data ? evidenceStats(data) : null), [data])
  const shown = useMemo(() => (data ? filterEvidence(data, filter) : []), [data, filter])

  if (status === 'error') return <ProjectLoadError message={loadError} onRetry={reload} />
  if (status === 'missing') return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center px-4 text-center">
      <FolderOpen aria-hidden size={32} className="text-ink-faint" />
      <h1 className="mt-4 font-display text-3xl text-ink">Project not found</h1>
      <Link to="/projects" className="btn-aurora mt-6 inline-flex h-11 items-center rounded-lg px-6 text-sm font-semibold no-underline">Back to projects</Link>
    </div>
  )
  if (!bundle || !stats) return (
    <div aria-busy="true" aria-label="Loading evidence" className="mx-auto max-w-5xl space-y-3 p-6"><div className="skeleton h-24" /><div className="skeleton h-32" /><div className="skeleton h-48" /></div>
  )

  const paperOf = (id: string) => bundle.papers.find((p) => p.id === id)
  const gapsUsing = (evidenceId: string) => bundle.gaps.filter((g) => g.links.some((l) => l.evidenceId === evidenceId))
  const traceable = stats.total > 0 && stats.locatedPct === 100
  const kinds = [...new Set((data ?? bundle).evidence.map((e) => e.kind))]
  const set = (p: Partial<EvidenceFilter>) => setFilter((f) => ({ ...f, ...p }))
  const chip = (on: boolean) => clsx('h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors', on ? 'border-transparent bg-brand text-white shadow-sm' : 'border-transparent bg-sunken text-ink-soft hover:bg-brand-soft hover:text-brand')

  return (
    <div className={embedded ? 'mx-auto w-full max-w-6xl pb-6' : 'mx-auto w-full max-w-6xl px-4 py-6 lg:px-8 lg:py-8'}>
      {!embedded && <Link to={`/projects/${bundle.project.id}`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-soft no-underline hover:text-brand"><ArrowLeft aria-hidden size={14} /> Back to the project</Link>}

      <header className="relative flex flex-wrap items-start justify-between gap-4 overflow-hidden rounded-3xl bg-brand px-6 py-6 text-white shadow-[0_18px_36px_-18px_rgb(66_99_216/0.7)]">
        <svg aria-hidden viewBox="0 0 400 200" preserveAspectRatio="xMaxYMid slice" className="pointer-events-none absolute inset-y-0 right-0 h-full w-1/2 opacity-25" fill="none" stroke="#fff" strokeWidth="1.2"><path d="M40 200 C80 140 20 100 120 70 S200 90 260 40 S360 20 400 0" /><path d="M100 200 C140 160 100 130 190 110 S280 120 340 80 S390 70 400 50" /><circle cx="330" cy="120" r="46" /><circle cx="330" cy="120" r="80" /></svg>
        <span aria-hidden className="pointer-events-none absolute bottom-4 right-10 size-5 rounded-full bg-pink/80" />
        <div className="relative min-w-0 flex-1 basis-80">
          {/* Inside the project page the project title is the page's h1, so this becomes its section heading. */}
          {embedded
            ? <h2 className="font-display text-[clamp(1.8rem,3.5vw,2.6rem)] leading-tight text-white">Evidence</h2>
            : <h1 className="font-display text-[clamp(1.8rem,3.5vw,2.6rem)] leading-tight text-white">Evidence</h1>}
          <p className="mt-1 truncate text-sm text-white/85" title={bundle.project.title}>Project: <span className="font-medium text-white">{bundle.project.title}</span></p>
          <p className="mt-3">
            {traceable
              ? <Badge tone="ok" icon={ShieldCheck} className="px-2.5 py-1">Every quote has a location in its source</Badge>
              : <Badge tone="warn" className="px-2.5 py-1">{stats.total === 0 ? 'No evidence collected yet' : `${stats.total - stats.located} of ${stats.total} quotes have no source location`}</Badge>}
          </p>
        </div>
        <div className="relative flex flex-wrap gap-2">
          <button type="button" onClick={() => downloadText('references.bib', toBibTeX(bundle.papers.filter((p) => (data ?? bundle).evidence.some((e) => e.paperId === p.id))), 'text/plain')}
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-white/40 bg-white/10 px-4 text-sm font-medium text-white transition-colors hover:bg-white/20">
            <Download aria-hidden size={15} /> BibTeX (.bib)
          </button>
          <button type="button" onClick={() => downloadText('evidence-pack.json', JSON.stringify(evidencePack(data ?? bundle), null, 2), 'application/json')}
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-semibold text-brand shadow-sm transition-colors hover:bg-brand-soft">
            <FileJson aria-hidden size={15} /> Export evidence pack (.json)
          </button>
        </div>
      </header>

      <section aria-label="Numbers" className="mt-5 grid gap-4 sm:grid-cols-2">
        <Stat tone="brand" icon={Quote} label="Evidence quotes" value={stats.total} hint={`${stats.located} with a source location`} />
        <Stat tone="ok" icon={ShieldCheck} label="Verified by you" value={`${stats.verifiedPct}%`} hint={`${stats.verified} of ${stats.total} quotes${stats.rejected ? `, ${stats.rejected} rejected` : ''}`} bar={stats.verifiedPct} />
      </section>

      <div className="mt-5">
        <section aria-label="Evidence library" className="min-w-0 space-y-4">
          <div className={clsx(card, 'space-y-3 p-4')}>
            <label className="relative block">
              <span className="sr-only">Search evidence</span>
              <Search aria-hidden size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
              <input type="search" value={filter.query} onChange={(e) => set({ query: e.target.value })} placeholder="Search quotes, papers, authors"
                className="h-10 w-full rounded-lg border border-line bg-canvas pl-9 pr-3 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-brand focus:bg-surface" />
            </label>
            <div role="group" aria-label="Kind" className="flex gap-2 overflow-x-auto pb-1">
              <button type="button" aria-pressed={filter.kind === 'all'} onClick={() => set({ kind: 'all' })} className={chip(filter.kind === 'all')}>All kinds ({(data ?? bundle).evidence.length})</button>
              {kinds.map((k) => (
                <button key={k} type="button" aria-pressed={filter.kind === k} onClick={() => set({ kind: k })} className={chip(filter.kind === k)}>
                  {KIND_LABEL[k]} ({(data ?? bundle).evidence.filter((e) => e.kind === k).length})
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-ink-soft">Check status
              <select value={filter.verification} onChange={(e) => set({ verification: e.target.value as EvidenceFilter['verification'] })}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink outline-none focus:border-brand">
                <option value="all">All</option>
                {Object.entries(VERIFICATION).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
          </div>

          <p className="text-sm text-ink-soft" aria-live="polite">{shown.length} of {(data ?? bundle).evidence.length} quotes</p>
          {(data ?? bundle).evidence.length === 0 && <p className={clsx(card, 'p-6 text-center text-sm text-ink-soft')}>No evidence yet. Compare papers first and quotes will be collected here.</p>}
          <ul className="space-y-3">
            {shown.map((e) => <li key={e.id}><EvidenceCard e={e} paper={paperOf(e.paperId)} gaps={gapsUsing(e.id).map((g) => g.title)} /></li>)}
          </ul>
        </section>

      </div>
    </div>
  )
}

function EvidenceCard({ e, paper, gaps }: { e: Evidence; paper?: Paper; gaps: string[] }) {
  const v = VERIFICATION[e.verification]
  return (
    <article className={clsx(card, 'p-4')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-brand px-2 py-0.5 font-mono text-[0.7rem] font-medium text-white">#{e.id.slice(0, 8)}</span>
        <Badge tone={v.tone} title={v.note}>{v.label}</Badge>
        <Badge tone="info">{KIND_LABEL[e.kind]}</Badge>
        {e.location && <span className="ml-auto inline-flex items-center gap-1 rounded-md border border-line bg-canvas px-2 py-0.5 font-mono text-[0.7rem] text-ink-soft"><MapPin aria-hidden size={11} />{e.location}</span>}
      </div>
      {!paper && e.external && (
        <>
          <h3 className="mt-3 font-sans text-base font-semibold leading-snug tracking-normal text-ink">{e.external.title}</h3>
          <p className="mt-0.5 font-mono text-[0.72rem] text-ink-faint">{[e.external.venue, e.external.year, e.external.doi && `DOI: ${e.external.doi}`].filter(Boolean).join(' · ')}</p>
          {e.external.url && /^https?:\/\//i.test(e.external.url) && <a href={e.external.url} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-block text-xs">Open source</a>}
          <p className="mt-1 text-xs text-ink-faint">Found by a literature check, not one of this project’s papers.</p>
        </>
      )}
      {paper && (
        <>
          <h3 className="mt-3 font-sans text-base font-semibold leading-snug tracking-normal text-ink">{authorsShort(paper.authors)} ({paper.year})</h3>
          <p className="text-sm text-ink-soft">{paper.title}</p>
          <p className="mt-0.5 font-mono text-[0.72rem] text-ink-faint">{[paper.venue, paper.doi && `DOI: ${paper.doi}`].filter(Boolean).join(' · ')}</p>
          {e.sourceUrl && <EvidenceSourceLink source={e.sourceUrl} location={e.location}
            className="mt-1 text-xs font-medium text-brand underline" />}
        </>
      )}
      {e.quote && <blockquote className="mt-3 flex gap-2.5 rounded-lg border-l-4 border-brand bg-brand-soft/60 px-3.5 py-3 font-serif text-[0.95rem] leading-relaxed text-ink">
        <Quote aria-hidden size={15} className="mt-1 shrink-0 text-brand" /><span>{e.quote}</span>
      </blockquote>}
      {e.claim && <p className="mt-2 text-sm text-ink-soft"><strong>AI assessment</strong> {e.claim}</p>}
      {!e.quote && e.external && <p className="mt-2 text-xs text-ink-faint">No verbatim quote was saved for this source.</p>}
      {gaps.length > 0 && <p className="mt-2 text-xs text-ink-faint">Used by gap{gaps.length > 1 ? 's' : ''}: <span className="text-ink-soft">{gaps.join('; ')}</span></p>}
    </article>
  )
}
