import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowLeft, Bot, Check, Cog, Download, FileJson, FolderOpen, History, MapPin, Package, Quote, Search, ShieldCheck, User } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { loadMissingEvidence } from '@/api/client'
import { ProjectProvider, useProject } from '@/store/project'
import { Badge } from '@/components/ui'
import { StageStepper } from '@/components/StageStepper'
import { STAGES, VERIFICATION, authorsShort, formatDateTime } from '@/lib/labels'
import { stageLabel } from '@/lib/progress'
import { readiness } from '@/lib/outline'
import { KIND_LABEL, downloadText, evidencePack, evidenceStats, filterEvidence, toBibTeX, type EvidenceFilter } from '@/lib/evidence'
import type { Evidence, HistoryEvent, Paper } from '@/types'
import { ProjectLoadError } from './shared'

const card = 'rounded-xl border border-line bg-surface'
const ACTOR: Record<HistoryEvent['actor'], { label: string; icon: LucideIcon }> = {
  user: { label: 'You', icon: User }, ai: { label: 'AI', icon: Bot }, system: { label: 'System', icon: Cog },
}

export function EvidencePage() {
  const { projectId = '' } = useParams()
  return <ProjectProvider projectId={projectId}><Content /></ProjectProvider>
}

/** Evidence library, what happened in the project, and an export for reviewers. All of it is read from the project, nothing is estimated. */
function Content() {
  const { status, loadError, reload, bundle } = useProject()
  const [filter, setFilter] = useState<EvidenceFilter>({ query: '', kind: 'all', verification: 'all' })
  const [log, setLog] = useState<'pipeline' | 'mine'>('pipeline')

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
  const ready = useMemo(() => (data ? readiness(data) : null), [data])

  if (status === 'error') return <ProjectLoadError message={loadError} onRetry={reload} />
  if (status === 'missing') return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center px-4 text-center">
      <FolderOpen aria-hidden size={32} className="text-ink-faint" />
      <h1 className="mt-4 font-display text-3xl text-ink">Project not found</h1>
      <Link to="/projects" className="btn-aurora mt-6 inline-flex h-11 items-center rounded-lg px-6 text-sm font-semibold no-underline">Back to projects</Link>
    </div>
  )
  if (!bundle || !stats || !ready) return (
    <div aria-busy="true" aria-label="Loading evidence" className="mx-auto max-w-5xl space-y-3 p-6"><div className="skeleton h-24" /><div className="skeleton h-32" /><div className="skeleton h-48" /></div>
  )

  const paperOf = (id: string) => bundle.papers.find((p) => p.id === id)
  const gapsUsing = (evidenceId: string) => bundle.gaps.filter((g) => g.links.some((l) => l.evidenceId === evidenceId))
  const events = [...bundle.history].sort((a, b) => b.at.localeCompare(a.at)).filter((e) => (log === 'mine' ? e.actor === 'user' : e.actor !== 'user'))
  const traceable = stats.total > 0 && stats.locatedPct === 100
  const kinds = [...new Set((data ?? bundle).evidence.map((e) => e.kind))]
  const set = (p: Partial<EvidenceFilter>) => setFilter((f) => ({ ...f, ...p }))
  const chip = (on: boolean) => clsx('h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors', on ? 'bg-grad border-transparent' : 'border-line bg-surface text-ink-soft hover:border-brand/40 hover:text-brand')

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 lg:px-8 lg:py-8">
      <Link to={`/projects/${bundle.project.id}`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-soft no-underline hover:text-brand"><ArrowLeft aria-hidden size={14} /> Back to the project</Link>

      <header className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-line bg-surface px-6 py-5">
        <div className="min-w-0 flex-1 basis-80">
          <p><span className="inline-flex rounded-md bg-brand px-2.5 py-0.5 font-mono text-[0.7rem] uppercase tracking-[0.08em] text-white">Evidence &amp; history</span></p>
          <h1 className="mt-2 font-display text-[clamp(1.8rem,3.5vw,2.6rem)] leading-tight text-ink">Evidence, audit trail &amp; export</h1>
          <p className="mt-1 truncate text-sm text-ink-soft" title={bundle.project.title}>Project: <span className="font-medium text-ink">{bundle.project.title}</span></p>
          <p className="mt-3">
            {traceable
              ? <Badge tone="ok" icon={ShieldCheck} className="px-2.5 py-1">Every quote has a location in its source</Badge>
              : <Badge tone="warn" className="px-2.5 py-1">{stats.total === 0 ? 'No evidence collected yet' : `${stats.total - stats.located} of ${stats.total} quotes have no source location`}</Badge>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => downloadText('references.bib', toBibTeX(bundle.papers.filter((p) => (data ?? bundle).evidence.some((e) => e.paperId === p.id))), 'text/plain')}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition-colors hover:border-brand hover:bg-brand-soft hover:text-brand">
            <Download aria-hidden size={15} /> BibTeX (.bib)
          </button>
          <button type="button" onClick={() => downloadText('evidence-pack.json', JSON.stringify(evidencePack(data ?? bundle), null, 2), 'application/json')}
            className="btn-aurora inline-flex h-10 items-center gap-1.5 rounded-lg px-4 text-sm font-semibold">
            <FileJson aria-hidden size={15} /> Export evidence pack (.json)
          </button>
        </div>
      </header>

      {bundle.journey && (
        <section aria-label="Pipeline" className={clsx(card, 'mt-5 p-4')}>
          <p className="mb-3 flex items-center justify-between font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint">
            <span>Research pipeline</span><span className="tabular text-brand">{bundle.journey.steps.filter((s) => s.status === 'completed').length}/{bundle.journey.steps.length} steps complete</span>
          </p>
          <div className="overflow-x-auto"><div className="min-w-[32rem]">
            <StageStepper tone="light" compact currentId={bundle.journey.current} label="Pipeline steps"
              items={bundle.journey.steps.map((s) => ({ id: s.id, label: stageLabel(s.id), status: s.status }))} />
          </div></div>
        </section>
      )}

      <section aria-label="Numbers" className="mt-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Num icon={Quote} label="Evidence quotes" value={stats.total} hint={`${stats.located} with a source location`} />
        <Num icon={ShieldCheck} label="Verified by you" value={`${stats.verifiedPct}%`} hint={`${stats.verified} of ${stats.total} quotes${stats.rejected ? `, ${stats.rejected} rejected` : ''}`} bar={stats.verifiedPct} />
        <Num icon={History} label="Recorded events" value={bundle.history.length} hint={`${bundle.history.filter((e) => e.actor === 'ai').length} by the AI, ${bundle.history.filter((e) => e.actor === 'user').length} by you`} />
        <Num icon={Package} label="Ready to write up" value={`${ready.score}%`} hint="Papers, gaps, evidence and direction" bar={ready.score} />
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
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

        <aside aria-label="History" className={clsx(card, 'h-fit min-w-0 p-4')}>
          <div role="tablist" aria-label="History" className="grid grid-cols-2 rounded-lg bg-sunken p-1">
            {([['pipeline', 'Pipeline history'], ['mine', 'My actions']] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={log === id} onClick={() => setLog(id)}
                className={clsx('h-9 rounded-md text-sm font-medium transition-colors', log === id ? 'bg-surface text-brand shadow-sm' : 'text-ink-soft hover:text-ink')}>{label}</button>
            ))}
          </div>
          <ol className="relative mt-4 space-y-3 border-l border-line-strong pl-4">
            {events.length === 0 && <li className="text-sm text-ink-faint">Nothing recorded here yet.</li>}
            {events.map((e) => {
              const a = ACTOR[e.actor]
              return (
                <li key={e.id} className="relative">
                  <span aria-hidden className="bg-grad absolute -left-[1.4rem] top-3 flex size-4 items-center justify-center rounded-full"><Check size={9} strokeWidth={3.5} /></span>
                  <div className="rounded-lg border border-line bg-canvas p-3">
                    <p className="flex items-center justify-between gap-2 font-mono text-[0.68rem] text-ink-faint">
                      <span className="inline-flex items-center gap-1"><a.icon aria-hidden size={11} />{a.label} · {STAGES.find((s) => s.id === e.stage)?.label ?? e.stage}</span>
                      <time dateTime={e.at} className="tabular">{formatDateTime(e.at)}</time>
                    </p>
                    <p className="mt-1 text-sm font-medium leading-snug text-ink">{e.title}</p>
                    {e.detail && <p className="mt-0.5 text-[0.82rem] text-ink-soft">{e.detail}</p>}
                  </div>
                </li>
              )
            })}
          </ol>
        </aside>
      </div>
    </div>
  )
}

function Num({ label, value, hint, bar, icon: Icon }: { label: string; value: React.ReactNode; hint: string; bar?: number; icon: LucideIcon }) {
  return (
    <div className={clsx(card, 'relative overflow-hidden p-4')}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-ink-soft">{label}</p>
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand"><Icon size={15} /></span>
      </div>
      <p className="tabular mt-2 font-display text-4xl leading-none text-ink">{value}</p>
      {bar !== undefined && <span aria-hidden className="mt-3 block h-1.5 overflow-hidden rounded-full bg-sunken"><span className="bar-fill block h-full rounded-full" style={{ width: `${bar}%` }} /></span>}
      <p className="mt-2 text-xs text-ink-faint">{hint}</p>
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
