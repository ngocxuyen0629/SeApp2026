import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import clsx from 'clsx'
import { ProgressBar, ProgressRing, Stat, accentFor } from './shared'
import { ArrowRight, ArrowUp, FileText, FolderKanban, History, LayoutGrid, Lightbulb, List, Plus, Sparkles, TrendingUp } from 'lucide-react'
import { createProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { StageStepper } from '@/components/StageStepper'
import { useAuth } from '@/store/auth'
import { formatDate } from '@/lib/labels'
import { progressOf, stageLabel, stepNumber, stepperItems } from '@/lib/progress'
import { useDocumentTitle } from '@/lib/useDocumentTitle'
import { clearStartIdea, readStartIdea } from '@/lib/startIdea'
import { STEP_HINT } from './JourneyBar'
import type { ProjectSummary } from '@/types'

const EXAMPLES = [
  'How can AI help students learn programming?',
  'Effects of sleep on memory in teenagers',
  'Explainable AI for medical imaging',
]

type Filter = 'all' | 'active' | 'done'
type Sort = 'recent' | 'progress' | 'title'

const card = 'rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgb(23_26_51/0.04)]'
const pill = (finished: boolean) => clsx('rounded-md px-2 py-0.5 text-[0.7rem] font-medium', finished ? 'bg-ok-bg text-ok' : 'bg-info-bg text-info')

/** The first screen after sign-in: start something new, see how the work is going, pick a project up again. */
export function HomePage() {
  useDocumentTitle('Your projects — Scholia')
  const { user } = useAuth()
  const { projects, refresh, query } = useOutletContext<WorkspaceContext>()
  const navigate = useNavigate()
  const [idea, setIdea] = useState(readStartIdea)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('recent')
  const [layout, setLayout] = useState<'grid' | 'list'>('grid')
  const box = useRef<HTMLTextAreaElement>(null)
  const startingNow = useRef(false)
  const resumed = useRef(false)
  const { key, search } = useLocation()
  // Arriving here (or pressing "New project" again while here) puts the cursor in the idea box
  useEffect(() => { box.current?.focus() }, [key])

  const sorted = useMemo(() => [...(projects ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [projects])
  const stats = useMemo(() => {
    const progress = sorted.map(progressOf)
    return {
      projects: sorted.length,
      papers: sorted.reduce((n, p) => n + p.paperCount, 0),
      gaps: sorted.reduce((n, p) => n + p.gapCount, 0),
      average: sorted.length ? Math.round(progress.reduce((n, p) => n + p.percent, 0) / sorted.length) : 0,
      finished: progress.filter((p) => p.finished).length,
    }
  }, [sorted])
  const counts = { all: sorted.length, active: sorted.length - stats.finished, done: stats.finished }
  const q = query.trim().toLowerCase()
  const shown = sorted
    .filter((p) => filter === 'all' || (filter === 'done') === progressOf(p).finished)
    .filter((p) => !q || `${p.title} ${p.originalIdea} ${p.domain}`.toLowerCase().includes(q))
    .sort((a, b) => sort === 'progress' ? progressOf(b).percent - progressOf(a).percent : sort === 'title' ? a.title.localeCompare(b.title) : 0)

  const start = useCallback(async (text: string) => {
    if (!text.trim() || startingNow.current) return
    startingNow.current = true
    setStarting(true)
    setStartError(null)
    try {
      const p = await createProject(text, true)
      clearStartIdea()
      refresh()
      navigate(`/projects/${p.id}`, { state: { startClarification: true } })
    } catch (e) {
      setStartError(e instanceof Error ? e.message : 'Could not start the project. Please try again.')
    } finally {
      startingNow.current = false
      setStarting(false)
    }
  }, [navigate, refresh])
  useEffect(() => {
    if (resumed.current) return
    const params = new URLSearchParams(search)
    if (params.get('start') !== 'idea') return
    resumed.current = true
    params.delete('start')
    navigate({ search: params.toString() }, { replace: true })
    const draft = readStartIdea()
    if (draft) void start(draft)
  }, [navigate, search, start])
  const submit = (e: FormEvent) => { e.preventDefault(); start(idea) }
  const latest = sorted[0]
  // What is waiting for the user, most recently touched first
  const next = sorted.filter((p) => !progressOf(p).finished).slice(0, 3)
  
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 lg:px-8 lg:py-10">
      <header className="hero-stagger relative overflow-hidden rounded-3xl bg-brand px-6 py-7 text-white shadow-[0_18px_36px_-18px_rgb(66_99_216/0.7)] sm:px-8 sm:py-9">
        <svg aria-hidden viewBox="0 0 400 200" preserveAspectRatio="xMaxYMid slice" className="pointer-events-none absolute inset-y-0 right-0 h-full w-3/5 opacity-30" fill="none" stroke="#fff" strokeWidth="1.2">
          <path d="M40 200 C80 140 20 100 120 70 S200 90 260 40 S360 20 400 0" />
          <path d="M80 200 C120 150 70 120 160 96 S240 110 300 64 S380 50 400 30" />
          <path d="M120 200 C160 160 120 140 200 120 S280 130 340 90 S390 80 400 62" />
          <circle cx="330" cy="120" r="46" /><circle cx="330" cy="120" r="72" /><circle cx="330" cy="120" r="98" />
        </svg>
        <span aria-hidden className="pointer-events-none absolute -right-6 -top-10 size-40 rounded-full bg-white/10" />
        <span aria-hidden className="pointer-events-none absolute bottom-4 right-24 size-6 rounded-full bg-pink/80" />
        <span aria-hidden className="pointer-events-none absolute right-48 top-6 size-3 rounded-full bg-peach/90" />
        <div className="relative min-w-0">
          <p className="inline-flex items-center gap-1.5 rounded-lg bg-white/20 px-3 py-1 text-xs font-medium">
            <History aria-hidden size={13} />{latest ? `Last activity ${formatDate(latest.updatedAt)}` : formatDate(new Date().toISOString())}
          </p>
          <h1 className="mt-4 font-display text-[clamp(2rem,4vw,3rem)] leading-[1.05] tracking-[-0.02em] text-white">
            {user ? `Hi ${user.name}!` : 'Welcome!'} Ready to research?
          </h1>
          <p className="mt-2 max-w-xl text-sm text-white/85">From a rough idea to a research direction you can explain: clarify it, find papers, compare them, find and validate gaps, and choose a direction.</p>
        </div>
      </header>

      {(
        <section aria-label="Overview" className="mt-7 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat icon={FolderKanban} tone="brand" label="Projects" value={stats.projects} hint={stats.projects ? `${counts.active} in progress` : 'Start your first idea below'} />
          <Stat icon={FileText} label="Papers found" value={stats.papers} hint="Across all projects" />
          <Stat icon={Lightbulb} tone="warn" label="Gaps proposed" value={stats.gaps} hint="Candidates, not confirmed" />
          <div className="col-span-2 flex min-w-0 items-center gap-4 rounded-2xl bg-surface p-4 shadow-[var(--shadow-card)] sm:col-span-1">
            <ProgressRing percent={stats.average} label="Average" size={104} />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[0.72rem] font-semibold uppercase tracking-[0.07em] text-ink-faint"><TrendingUp aria-hidden size={14} className="shrink-0 text-ok" />Average progress</p>
              <p className="tabular mt-1.5 text-sm font-semibold text-ink">{stats.average}%</p>
              <p className="mt-1 text-xs text-ink-soft">Across all 6 steps · {stats.finished} of {stats.projects} finished</p>
            </div>
          </div>
        </section>
      )}

      {latest && (
        <section aria-labelledby="continue" className="mt-8">
          <h2 id="continue" className="sr-only">Continue where you left off</h2>
          <FeaturedProject p={latest} />
        </section>
      )}

      <section aria-labelledby="new-idea" className="mt-8">
        <h2 id="new-idea" className="mb-2 font-sans text-sm font-semibold tracking-normal text-ink">New project</h2>
        <form onSubmit={submit} className={clsx(card, 'p-3 transition-[border-color,box-shadow] duration-200 focus-within:border-brand focus-within:shadow-[0_0_0_4px_rgb(66_99_216/0.14)]')}>
          <label htmlFor="idea" className="sr-only">Your research idea</label>
          <textarea id="idea" ref={box} rows={2} value={idea} onChange={(e) => setIdea(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); start(idea) } }}
            placeholder="Describe it in a sentence, e.g. How can AI help university students learn programming?"
            className="w-full resize-none bg-transparent px-2 py-1.5 text-base text-ink outline-none placeholder:text-ink-faint" />
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="hidden text-xs text-ink-faint sm:inline">Enter to start · Shift+Enter for a new line</span>
            <button type="submit" disabled={!idea.trim() || starting} aria-label="Start"
              className="btn-aurora ml-auto inline-flex size-10 items-center justify-center rounded-full disabled:opacity-30">
              <ArrowUp aria-hidden size={18} strokeWidth={2.5} />
            </button>
          </div>
        </form>
        {startError && <p role="alert" className="mt-2 text-sm text-bad">{startError}</p>}
        <ul className="stagger mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((e) => (
            <li key={e}>
              <button type="button" onClick={() => { setIdea(e); box.current?.focus() }}
                className="rounded-full border border-line bg-surface px-3.5 py-1.5 text-sm text-ink-soft transition-[transform,background-color,color,border-color] duration-200 hover:-translate-y-0.5 hover:border-brand/40 hover:bg-brand-soft hover:text-brand active:scale-95">
                <Sparkles aria-hidden size={13} className="mr-1.5 inline text-lilac" />{e}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {(
        <>
          <section aria-labelledby="all-projects" className="mt-10">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="all-projects" className="font-display text-2xl text-ink">Your projects</h2>
                <p className="text-sm text-ink-soft">{q ? `${shown.length} matching “${query.trim()}”` : 'Track every research project you have started'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div role="tablist" aria-label="Filter projects" className="flex gap-1 rounded-lg border border-line bg-surface p-1">
                  {([['all', 'All'], ['active', 'In progress'], ['done', 'Finished']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}
                      className={clsx('h-8 rounded-md px-3 text-xs font-medium transition-colors', filter === id ? 'bg-grad shadow-sm' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
                      {label} <span className="tabular opacity-70">{counts[id]}</span>
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1.5 text-xs text-ink-soft">
                  <span className="sr-only">Sort</span>
                  <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}
                    className="h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink outline-none focus:border-brand">
                    <option value="recent">Recently updated</option>
                    <option value="progress">Most progress</option>
                    <option value="title">Title</option>
                  </select>
                </label>
                <div role="group" aria-label="Layout" className="flex gap-1 rounded-lg border border-line bg-surface p-1">
                  {([['grid', 'Grid', LayoutGrid], ['list', 'List', List]] as const).map(([id, label, Icon]) => (
                    <button key={id} type="button" aria-pressed={layout === id} aria-label={`${label} layout`} onClick={() => setLayout(id)}
                      className={clsx('inline-flex size-8 items-center justify-center rounded-md transition-colors', layout === id ? 'bg-grad shadow-sm' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
                      <Icon aria-hidden size={14} />
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {layout === 'grid' ? (
              <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {shown.map((p, i) => <li key={p.id} className="card-in" style={{ '--i': i } as React.CSSProperties}><ProjectCard p={p} /></li>)}
                {!q && (
                  <li>
                    <button type="button" onClick={() => { box.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); box.current?.focus() }}
                      className="group flex h-full min-h-52 w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line-strong bg-canvas p-6 text-center transition-colors hover:border-brand/50 hover:bg-brand-soft">
                      <span aria-hidden className="flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand transition-transform duration-300 group-hover:rotate-90"><Plus size={20} /></span>
                      <span className="font-sans text-base font-semibold text-ink">New project</span>
                      <span className="max-w-56 text-xs text-ink-soft">Begin with a research question or a hypothesis and let the assistant help you clarify it.</span>
                    </button>
                  </li>
                )}
              </ul>
            ) : (
              <ul className={clsx(card, 'divide-y divide-line overflow-hidden')}>
                {shown.map((p) => <li key={p.id}><ProjectRow p={p} /></li>)}
              </ul>
            )}
            {shown.length === 0 && (q || latest) && <p className="mt-3 text-sm text-ink-soft">{q ? 'No project matches your search.' : 'No projects match this filter.'}</p>}
          </section>

          {next.length > 0 && !q && (
            <section aria-labelledby="waiting" className="mt-10">
              <h2 id="waiting" className="mb-3 flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink">
                <Sparkles aria-hidden size={16} className="text-brand" /> What is waiting for you
              </h2>
              <ul className="grid gap-4 md:grid-cols-3">
                {next.map((p) => <li key={p.id}><Signal p={p} /></li>)}
              </ul>
            </section>
          )}
        </>
      )}

      <footer className="mt-12 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-line pt-5 text-xs text-ink-faint">
        <span>Scholia · Research Discovery Platform</span>
        <span>Gaps and extracted values keep the quotes they rest on.</span>
      </footer>
    </div>
  )
}

function FeaturedProject({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  return (
    <div className={clsx(card, 'overflow-hidden')}>
      <div className="p-5 lg:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-64">
            <p className="flex flex-wrap items-center gap-2">
              <span className={clsx('inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-[0.7rem] font-medium', pr.finished ? 'bg-ok-bg text-ok' : 'bg-grad')}>
                <span aria-hidden className={clsx('size-1.5 rounded-full', pr.finished ? 'bg-ok' : 'bg-emerald-400')} />
                {pr.finished ? 'Journey complete' : 'Active workspace'}
              </span>
              {!pr.finished && pr.current && (
                <span className="rounded-md bg-sunken px-2.5 py-0.5 font-mono text-[0.65rem] uppercase tracking-[0.06em] text-ink-soft">
                  Step {stepNumber(pr.current.id)} of {pr.total} · {stageLabel(pr.current.id)}
                </span>
              )}
            </p>
            <h3 className="mt-3 font-sans text-xl font-semibold leading-snug tracking-normal text-ink">{p.title}</h3>
            {p.originalIdea && p.originalIdea !== p.title && <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{p.originalIdea}</p>}
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-faint">
              <span className="inline-flex items-center gap-1"><FileText aria-hidden size={12} />{p.paperCount} {p.paperCount === 1 ? 'paper' : 'papers'}</span>
              <span className="inline-flex items-center gap-1"><Lightbulb aria-hidden size={12} />{p.gapCount} {p.gapCount === 1 ? 'gap' : 'gaps'}</span>
              <span>Updated {formatDate(p.updatedAt)}</span>
              {p.domain && <span className="rounded-md bg-sunken px-2 py-px text-ink-soft">{p.domain}</span>}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link to={`/projects/${p.id}?tab=activity`}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink no-underline transition-colors hover:bg-sunken">
              <History aria-hidden size={15} /> Activity
            </Link>
            <Link to={`/projects/${p.id}`}
              className="btn-aurora group inline-flex h-10 items-center gap-2 rounded-lg px-5 text-sm font-semibold no-underline">
              Open project <ArrowRight aria-hidden size={15} className="transition-transform duration-300 group-hover:translate-x-1" />
            </Link>
          </div>
        </div>
      </div>

      <div className="border-t border-line bg-canvas px-5 py-4 lg:px-6">
        <p className="mb-3 flex items-center justify-between font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint">
          <span>Research journey</span>
          <span className="tabular text-brand">Overall progress: {pr.percent}%</span>
        </p>
        <div className="overflow-x-auto pb-1">
          <div className="min-w-[32rem]"><StageStepper tone="light" items={stepperItems(p)} currentId={pr.current?.id} label={`Journey of ${p.title}`} /></div>
        </div>
      </div>
    </div>
  )
}

function ProjectCard({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  return (
    <Link to={`/projects/${p.id}`} className={clsx(card, 'group relative flex h-full min-h-52 flex-col gap-2.5 overflow-hidden p-4 text-ink no-underline transition-[transform,box-shadow,border-color] duration-300 hover:-translate-y-1 hover:border-brand/40 hover:shadow-pop')}>
      <span className="flex items-center justify-between gap-2 pt-1">
        <span className={clsx(pill(pr.finished), 'inline-flex items-center gap-1.5')}><span aria-hidden className={clsx('size-1.5 rounded-full', pr.finished ? 'bg-ok' : 'bg-brand')} />{pr.finished ? 'Finished' : pr.current ? stageLabel(pr.current.id) : 'In progress'}</span>
        <span className="text-[0.7rem] text-ink-faint">{formatDate(p.updatedAt)}</span>
      </span>
      <span className="line-clamp-2 font-sans text-[0.95rem] font-semibold leading-snug">{p.title}</span>
      {p.originalIdea && p.originalIdea !== p.title && <span className="line-clamp-2 text-xs text-ink-soft">{p.originalIdea}</span>}
      <span className="mt-auto block">
        <span className="mb-1.5 flex items-center justify-between text-[0.7rem] text-ink-soft">
          <span>Progress</span><span className="tabular font-medium text-ink">{pr.done}/{pr.total} steps</span>
        </span>
        <span aria-hidden className="block h-2 overflow-hidden rounded-full bg-sunken">
          <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${pr.percent}%`, background: accentFor(p.id) }} />
        </span>
        <span className="mt-3 flex items-center gap-2 border-t border-line pt-3 text-xs text-ink-soft">
          <span className="inline-flex items-center gap-1 rounded-md bg-sunken px-2 py-0.5"><FileText aria-hidden size={12} />{p.paperCount} papers</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-sunken px-2 py-0.5"><Lightbulb aria-hidden size={12} />{p.gapCount} gaps</span>
          <span aria-hidden className="ml-auto flex size-7 items-center justify-center rounded-full bg-brand-soft text-brand transition-[background-color,color,transform] duration-300 group-hover:translate-x-0.5 group-hover:bg-brand group-hover:text-white"><ArrowRight size={14} /></span>
        </span>
      </span>
    </Link>
  )
}

/** One line about what the user can do next in a project. */
function Signal({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  const step = pr.current
  return (
    <Link to={`/projects/${p.id}`} className={clsx(card, 'group flex h-full gap-3 p-4 text-ink no-underline transition-colors hover:border-brand/40')}>
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand"><Sparkles size={16} /></span>
      <span className="min-w-0">
        <span className="block font-mono text-[0.68rem] uppercase tracking-[0.08em] text-brand">{step ? stageLabel(step.id) : 'Review'}</span>
        <span className="line-clamp-1 text-sm font-semibold">{p.title}</span>
        <span className="mt-0.5 block text-[0.8rem] leading-snug text-ink-soft">{step ? STEP_HINT[step.id] : ''}</span>
      </span>
    </Link>
  )
}

/** The list layout: one row per project. */
function ProjectRow({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  return (
    <Link to={`/projects/${p.id}`} className="group flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 text-ink no-underline transition-colors hover:bg-canvas">
      <span className="min-w-0 flex-1 basis-56">
        <span className="block truncate text-sm font-semibold">{p.title}</span>
        <span className="block truncate text-xs text-ink-faint">{formatDate(p.updatedAt)}{p.domain ? ` · ${p.domain}` : ''}</span>
      </span>
      <span className={clsx('shrink-0', pill(pr.finished))}>{pr.finished ? 'Finished' : pr.current ? stageLabel(pr.current.id) : 'In progress'}</span>
      <span className="flex w-40 shrink-0 items-center gap-2 text-xs text-ink-soft">
        <ProgressBar percent={pr.percent} color={accentFor(p.id)} className="flex-1" />
        <span className="tabular">{pr.done}/{pr.total} steps</span>
      </span>
      <span className="flex shrink-0 items-center gap-3 text-xs text-ink-soft">
        <span className="inline-flex items-center gap-1"><FileText aria-hidden size={12} />{p.paperCount}</span>
        <span className="inline-flex items-center gap-1"><Lightbulb aria-hidden size={12} />{p.gapCount}</span>
        <ArrowRight aria-hidden size={14} className="transition-transform duration-300 group-hover:translate-x-1 group-hover:text-brand" />
      </span>
    </Link>
  )
}
