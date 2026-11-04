import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowRight, ArrowUp, FileText, FolderKanban, History, LayoutGrid, Lightbulb, List, Plus, TrendingUp } from 'lucide-react'
import { createProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { StageStepper } from '@/components/StageStepper'
import { Magnetic } from '@/components/motion/Magnetic'
import { SpotCard } from '@/components/motion/Spotlight'
import { useAuth } from '@/store/auth'
import { formatDate } from '@/lib/labels'
import { progressOf, stageLabel, stepperItems } from '@/lib/progress'
import { STEP_HINT } from './JourneyBar'
import type { ProjectSummary } from '@/types'

const EXAMPLES = [
  'How can AI help students learn programming?',
  'Effects of sleep on memory in teenagers',
  'Explainable AI for medical imaging',
]

type Filter = 'all' | 'active' | 'done'
type Sort = 'recent' | 'progress' | 'title'

/** The first screen after sign-in: start something new, see how the work is going, pick a project up again. */
export function HomePage() {
  const { user } = useAuth()
  const { projects, refresh, query } = useOutletContext<WorkspaceContext>()
  const navigate = useNavigate()
  const [idea, setIdea] = useState('')
  const [starting, setStarting] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('recent')
  const [layout, setLayout] = useState<'grid' | 'list'>('grid')
  const box = useRef<HTMLTextAreaElement>(null)
  const { key } = useLocation()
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
  // What is waiting for the user, most recently touched first
  const next = sorted.filter((p) => !progressOf(p).finished).slice(0, 3)

  const start = async (text: string) => {
    if (!text.trim() || starting) return
    setStarting(true)
    try {
      const p = await createProject(text)
      refresh()
      navigate(`/projects/${p.id}`)
    } catch { /* stay on the page so the idea is not lost */ } finally { setStarting(false) }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); start(idea) }
  const latest = sorted[0]

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 lg:px-8 lg:py-10">
      <header className="hero-stagger flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <p className="font-mono text-xs uppercase tracking-[0.12em] text-white/50">{user ? `Hi ${user.name}` : 'Welcome'}</p>
          <h1 className="mt-2 font-display text-[clamp(2.2rem,4.5vw,3.5rem)] leading-[1.03] tracking-[-0.02em] text-white">
            Research <em className="text-peach">workspace</em>
          </h1>
          <p className="mt-2 max-w-xl text-sm text-white/60">From a rough idea to a research direction you can explain: clarify, find papers, compare them, check the gaps.</p>
        </div>
        {latest && <p className="tabular text-xs text-white/45">Last activity {formatDate(latest.updatedAt)}</p>}
      </header>

      {latest && (
        <section aria-label="Overview" className="mt-7 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <DarkStat icon={FolderKanban} label="Projects" value={stats.projects} hint={`${counts.active} in progress`} />
          <DarkStat icon={FileText} label="Papers found" value={stats.papers} hint="Across all projects" />
          <DarkStat icon={Lightbulb} label="Gaps proposed" value={stats.gaps} hint="Candidates, not confirmed" />
          <DarkStat icon={TrendingUp} label="Average progress" value={`${stats.average}%`} hint="Of the six steps" bar={stats.average} />
        </section>
      )}

      <section aria-labelledby="new-idea" className="mt-7">
        <h2 id="new-idea" className="mb-2 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45">Start a new idea</h2>
        <form onSubmit={submit} className="glow-ring [animation:seapp-rise_0.9s_var(--ease-out)_0.2s_both]">
          <div className="rounded-[1.2rem] bg-night p-2.5">
            <label htmlFor="idea" className="sr-only">Your research idea</label>
            <textarea id="idea" ref={box} rows={2} value={idea} onChange={(e) => setIdea(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); start(idea) } }}
              placeholder="Describe it in a sentence, e.g. How can AI help university students learn programming?"
              className="w-full resize-none bg-transparent px-3 py-2 text-base text-white outline-none placeholder:text-white/35" />
            <div className="flex items-center justify-between gap-2 px-2 pb-0.5">
              <span className="hidden text-xs text-white/35 sm:inline">Enter to start · Shift+Enter for a new line</span>
              <Magnetic className="ml-auto" strength={0.25}>
                <button type="submit" disabled={!idea.trim() || starting} aria-label="Start"
                  className="btn-aurora inline-flex size-11 items-center justify-center rounded-full text-night disabled:opacity-30">
                  <ArrowUp aria-hidden size={18} strokeWidth={2.5} />
                </button>
              </Magnetic>
            </div>
          </div>
        </form>
        <ul className="stagger mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((e) => (
            <li key={e}>
              <button type="button" onClick={() => { setIdea(e); box.current?.focus() }}
                className="glass rounded-full px-3.5 py-1.5 text-sm text-white/70 transition-[transform,background-color,color] duration-200 hover:-translate-y-0.5 hover:bg-white/12 hover:text-white active:scale-95">
                {e}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {latest && (
        <>
          <section aria-labelledby="continue" className="mt-8">
            <h2 id="continue" className="mb-3 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45">Continue where you left off</h2>
            <FeaturedProject p={latest} />
          </section>

          {next.length > 0 && !q && (
            <section aria-labelledby="waiting" className="mt-8">
              <h2 id="waiting" className="mb-3 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45">What is waiting for you</h2>
              <ul className="grid gap-3 md:grid-cols-3">
                {next.map((p) => <li key={p.id}><NextStep p={p} /></li>)}
              </ul>
            </section>
          )}

          <section aria-labelledby="all-projects" className="mt-10">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="all-projects" className="font-display text-2xl text-white">Your projects</h2>
                <p className="text-sm text-white/55">{q ? `${shown.length} matching “${query.trim()}”` : 'Everything you have started'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div role="tablist" aria-label="Filter projects" className="flex gap-1 rounded-full bg-white/8 p-1">
                  {([['all', 'All'], ['active', 'In progress'], ['done', 'Finished']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}
                      className={clsx('h-8 rounded-full px-3.5 text-xs font-medium transition-colors', filter === id ? 'bg-peach text-night' : 'text-white/70 hover:text-white')}>
                      {label} <span className="tabular opacity-70">{counts[id]}</span>
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1.5 text-xs text-white/55">
                  <span>Sort</span>
                  <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}
                    className="h-9 rounded-full border border-white/12 bg-night px-3 text-xs text-white outline-none focus:border-peach/60">
                    <option value="recent">Recently updated</option>
                    <option value="progress">Most progress</option>
                    <option value="title">Title</option>
                  </select>
                </label>
                <div role="group" aria-label="Layout" className="flex gap-1 rounded-full bg-white/8 p-1">
                  {([['grid', 'Grid', LayoutGrid], ['list', 'List', List]] as const).map(([id, label, Icon]) => (
                    <button key={id} type="button" aria-pressed={layout === id} aria-label={`${label} layout`} onClick={() => setLayout(id)}
                      className={clsx('inline-flex size-8 items-center justify-center rounded-full transition-colors', layout === id ? 'bg-peach text-night' : 'text-white/70 hover:text-white')}>
                      <Icon aria-hidden size={14} />
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {layout === 'grid' ? (
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {shown.map((p, i) => <li key={p.id} className="card-in" style={{ '--i': i } as React.CSSProperties}><ProjectCard p={p} /></li>)}
                <li className="card-in" style={{ '--i': shown.length } as React.CSSProperties}>
                  <button type="button" onClick={() => { window.scrollTo({ top: 0 }); box.current?.focus() }}
                    className="group flex h-full min-h-44 w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/20 p-4 text-center text-white/70 transition-[border-color,background-color,color] duration-200 hover:border-peach/60 hover:bg-white/5 hover:text-white">
                    <span aria-hidden className="flex size-10 items-center justify-center rounded-full bg-white/10 transition-transform duration-300 group-hover:rotate-90"><Plus size={18} /></span>
                    <span className="text-sm font-medium">New research idea</span>
                    <span className="text-xs text-white/45">Write it in the box above</span>
                  </button>
                </li>
              </ul>
            ) : (
              <ul className="divide-y divide-white/8 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03]">
                {shown.map((p) => <li key={p.id}><ProjectRow p={p} /></li>)}
              </ul>
            )}
            {shown.length === 0 && <p className="mt-3 text-sm text-white/55">{q ? 'No project matches your search.' : 'No projects match this filter.'}</p>}
          </section>
        </>
      )}
    </div>
  )
}

function DarkStat({ icon: Icon, label, value, hint, bar }: { icon: typeof FileText; label: string; value: React.ReactNode; hint: string; bar?: number }) {
  return (
    <div className="glass rounded-2xl p-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-white/60">{label}</p>
        <span aria-hidden className="flex size-7 items-center justify-center rounded-lg bg-white/10 text-peach"><Icon size={14} /></span>
      </div>
      <p className="tabular mt-2 font-display text-3xl leading-none text-white">{value}</p>
      {bar !== undefined && (
        <span aria-hidden className="mt-2 block h-1 overflow-hidden rounded-full bg-white/12"><span className="line-aurora block h-full rounded-full" style={{ width: `${bar}%` }} /></span>
      )}
      <p className="mt-2 text-[0.72rem] text-white/45">{hint}</p>
    </div>
  )
}

function FeaturedProject({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  return (
    <SpotCard className="glass rounded-3xl">
      <div className="p-5 lg:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-64">
            <p className="flex flex-wrap items-center gap-2">
              <span className={clsx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[0.7rem] font-medium', pr.finished ? 'bg-emerald-400/15 text-emerald-300' : 'bg-peach/15 text-peach')}>
                <span aria-hidden className={clsx('size-1.5 rounded-full', pr.finished ? 'bg-emerald-300' : 'animate-pulse bg-peach')} />
                {pr.finished ? 'Journey complete' : 'Active'}
              </span>
              {!pr.finished && pr.current && (
                <span className="rounded-full bg-white/8 px-2.5 py-0.5 font-mono text-[0.65rem] uppercase tracking-[0.06em] text-white/70">
                  Step {pr.done + 1} of {pr.total} · {stageLabel(pr.current.id)}
                </span>
              )}
            </p>
            <h3 className="mt-2.5 font-sans text-xl font-semibold leading-snug tracking-normal text-white">{p.title}</h3>
            {p.originalIdea && p.originalIdea !== p.title && <p className="mt-1 line-clamp-2 text-sm text-white/55">{p.originalIdea}</p>}
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/45">
              <span className="inline-flex items-center gap-1"><FileText aria-hidden size={12} />{p.paperCount} {p.paperCount === 1 ? 'paper' : 'papers'}</span>
              <span className="inline-flex items-center gap-1"><Lightbulb aria-hidden size={12} />{p.gapCount} {p.gapCount === 1 ? 'gap' : 'gaps'}</span>
              <span>Updated {formatDate(p.updatedAt)}</span>
              {p.domain && <span className="rounded-full bg-white/8 px-2 py-px text-white/60">{p.domain}</span>}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link to={`/projects/${p.id}?tab=activity`}
              className="inline-flex h-11 items-center gap-1.5 rounded-full border border-white/15 px-4 text-sm font-medium text-white/80 no-underline transition-colors hover:border-white/30 hover:bg-white/8 hover:text-white">
              <History aria-hidden size={15} /> Activity
            </Link>
            <Link to={`/projects/${p.id}`}
              className="btn-aurora group inline-flex h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold text-night no-underline">
              Open workspace <ArrowRight aria-hidden size={15} className="transition-transform duration-300 group-hover:translate-x-1" />
            </Link>
          </div>
        </div>

        <div className="mt-6 border-t border-white/10 pt-4">
          <p className="mb-3 flex items-center justify-between font-mono text-[0.68rem] uppercase tracking-[0.1em] text-white/45">
            <span>Research journey</span>
            <span className="tabular text-white/60">Overall progress: {pr.percent}%</span>
          </p>
          <div className="scroll-dark overflow-x-auto pb-1">
            <div className="min-w-[32rem]"><StageStepper items={stepperItems(p)} currentId={pr.current?.id} label={`Journey of ${p.title}`} /></div>
          </div>
        </div>
      </div>
    </SpotCard>
  )
}

function ProjectCard({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  return (
    <SpotCard className="glass group h-full rounded-2xl transition-transform duration-300 hover:-translate-y-1">
      <Link to={`/projects/${p.id}`} className="flex h-full min-h-44 flex-col gap-2.5 p-4 text-white no-underline">
        <span className="flex items-center justify-between gap-2">
          <span className={clsx('rounded-full px-2.5 py-0.5 text-[0.7rem] font-medium', pr.finished ? 'bg-emerald-400/15 text-emerald-300' : 'bg-peach/15 text-peach')}>
            {pr.finished ? 'Finished' : pr.current ? stageLabel(pr.current.id) : 'In progress'}
          </span>
          <span className="text-[0.7rem] text-white/40">{formatDate(p.updatedAt)}</span>
        </span>
        <span className="line-clamp-2 text-[0.95rem] font-semibold leading-snug">{p.title}</span>
        {p.originalIdea && p.originalIdea !== p.title && <span className="line-clamp-2 text-xs text-white/50">{p.originalIdea}</span>}
        <span className="mt-auto block">
          <span className="mb-1.5 flex items-center justify-between text-[0.7rem] text-white/55">
            <span>Progress</span><span className="tabular">{pr.done}/{pr.total} steps</span>
          </span>
          <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-white/12">
            <span className="line-aurora block h-full rounded-full transition-[width] duration-500" style={{ width: `${pr.percent}%` }} />
          </span>
          <span className="mt-3 flex items-center gap-3 text-xs text-white/50">
            <span className="inline-flex items-center gap-1"><FileText aria-hidden size={12} />{p.paperCount}</span>
            <span className="inline-flex items-center gap-1"><Lightbulb aria-hidden size={12} />{p.gapCount}</span>
            <ArrowRight aria-hidden size={14} className="ml-auto transition-transform duration-300 group-hover:translate-x-1 group-hover:text-peach" />
          </span>
        </span>
      </Link>
    </SpotCard>
  )
}

/** One line about what the user can do next in a project that is not finished. */
function NextStep({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  const step = pr.current
  return (
    <Link to={`/projects/${p.id}`} className="glass group flex h-full flex-col gap-1.5 rounded-2xl p-4 text-white no-underline transition-transform duration-300 hover:-translate-y-1">
      <span className="font-mono text-[0.68rem] uppercase tracking-[0.08em] text-peach">{step ? stageLabel(step.id) : 'Review'}</span>
      <span className="line-clamp-1 text-sm font-semibold">{p.title}</span>
      <span className="text-[0.8rem] leading-snug text-white/60">{step ? STEP_HINT[step.id] : ''}</span>
      <span className="mt-auto inline-flex items-center gap-1 pt-2 text-xs text-white/55 transition-colors group-hover:text-peach">
        Continue <ArrowRight aria-hidden size={13} className="transition-transform duration-300 group-hover:translate-x-1" />
      </span>
    </Link>
  )
}

/** The list layout: one row per project. */
function ProjectRow({ p }: { p: ProjectSummary }) {
  const pr = progressOf(p)
  return (
    <Link to={`/projects/${p.id}`} className="group flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 text-white no-underline transition-colors hover:bg-white/5">
      <span className="min-w-0 flex-1 basis-56">
        <span className="block truncate text-sm font-semibold">{p.title}</span>
        <span className="block truncate text-xs text-white/45">{formatDate(p.updatedAt)}{p.domain ? ` · ${p.domain}` : ''}</span>
      </span>
      <span className={clsx('shrink-0 rounded-full px-2.5 py-0.5 text-[0.7rem] font-medium', pr.finished ? 'bg-emerald-400/15 text-emerald-300' : 'bg-peach/15 text-peach')}>
        {pr.finished ? 'Finished' : pr.current ? stageLabel(pr.current.id) : 'In progress'}
      </span>
      <span className="flex w-40 shrink-0 items-center gap-2 text-xs text-white/55">
        <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/12"><span className="line-aurora block h-full rounded-full" style={{ width: `${pr.percent}%` }} /></span>
        <span className="tabular">{pr.done}/{pr.total} steps</span>
      </span>
      <span className="flex shrink-0 items-center gap-3 text-xs text-white/50">
        <span className="inline-flex items-center gap-1"><FileText aria-hidden size={12} />{p.paperCount}</span>
        <span className="inline-flex items-center gap-1"><Lightbulb aria-hidden size={12} />{p.gapCount}</span>
        <ArrowRight aria-hidden size={14} className="transition-transform duration-300 group-hover:translate-x-1 group-hover:text-peach" />
      </span>
    </Link>
  )
}
