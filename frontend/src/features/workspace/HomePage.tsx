import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowRight, ArrowUp, FileText, FolderKanban, Lightbulb, Plus, TrendingUp } from 'lucide-react'
import { createProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { StageStepper } from '@/components/StageStepper'
import { Magnetic } from '@/components/motion/Magnetic'
import { SpotCard } from '@/components/motion/Spotlight'
import { useAuth } from '@/store/auth'
import { formatDate } from '@/lib/labels'
import { progressOf, stageLabel, stepperItems } from '@/lib/progress'
import type { ProjectSummary } from '@/types'

const EXAMPLES = [
  'How can AI help students learn programming?',
  'Effects of sleep on memory in teenagers',
  'Explainable AI for medical imaging',
]

type Filter = 'all' | 'active' | 'done'

/** The first screen after sign-in: start something new, see how the work is going, pick a project up again. */
export function HomePage() {
  const { user } = useAuth()
  const { projects, refresh } = useOutletContext<WorkspaceContext>()
  const navigate = useNavigate()
  const [idea, setIdea] = useState('')
  const [starting, setStarting] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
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
  const shown = sorted.filter((p) => filter === 'all' || (filter === 'done') === progressOf(p).finished)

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
      <header className="hero-stagger">
        <p className="font-mono text-xs uppercase tracking-[0.12em] text-white/50">{user ? `Hi ${user.name}` : 'Welcome'}</p>
        <h1 className="mt-2 font-display text-[clamp(2rem,4.5vw,3.25rem)] leading-[1.05] tracking-[-0.02em] text-white">
          What do you want to <em className="text-peach">research?</em>
        </h1>
        <p className="mt-2 max-w-xl text-sm text-white/60">Describe it in a sentence, even a rough one. I will ask a few questions, find papers and look for gaps.</p>
      </header>

      <form onSubmit={submit} className="glow-ring mt-6 [animation:seapp-rise_0.9s_var(--ease-out)_0.2s_both]">
        <div className="rounded-[1.2rem] bg-night p-2.5">
          <label htmlFor="idea" className="sr-only">Your research idea</label>
          <textarea id="idea" ref={box} rows={2} value={idea} onChange={(e) => setIdea(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); start(idea) } }}
            placeholder="e.g. How can AI help university students learn programming?"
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

      {latest && (
        <>
          <section aria-label="Overview" className="mt-10 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <DarkStat icon={FolderKanban} label="Projects" value={stats.projects} hint={`${counts.active} in progress`} />
            <DarkStat icon={FileText} label="Papers found" value={stats.papers} hint="Across all projects" />
            <DarkStat icon={Lightbulb} label="Gaps proposed" value={stats.gaps} hint="Candidates, not confirmed" />
            <DarkStat icon={TrendingUp} label="Average progress" value={`${stats.average}%`} hint="Of the six steps" bar={stats.average} />
          </section>

          <section aria-labelledby="continue" className="mt-8">
            <h2 id="continue" className="mb-3 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45">Continue where you left off</h2>
            <FeaturedProject p={latest} />
          </section>

          <section aria-labelledby="all-projects" className="mt-10">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="all-projects" className="font-display text-2xl text-white">Your projects</h2>
                <p className="text-sm text-white/55">Newest first</p>
              </div>
              <div role="tablist" aria-label="Filter projects" className="flex gap-1 rounded-full bg-white/8 p-1">
                {([['all', 'All'], ['active', 'In progress'], ['done', 'Finished']] as const).map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}
                    className={clsx('h-8 rounded-full px-3.5 text-xs font-medium transition-colors', filter === id ? 'bg-peach text-night' : 'text-white/70 hover:text-white')}>
                    {label} <span className="tabular opacity-70">{counts[id]}</span>
                  </button>
                ))}
              </div>
            </div>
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
            {shown.length === 0 && <p className="mt-3 text-sm text-white/55">No projects match this filter.</p>}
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
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <p className="font-mono text-[0.68rem] uppercase tracking-[0.08em] text-peach">
              {pr.finished ? 'Journey complete' : `Step ${pr.done + 1} of ${pr.total} · ${pr.current ? stageLabel(pr.current.id) : ''}`}
            </p>
            <h3 className="mt-1.5 font-sans text-xl font-semibold leading-snug tracking-normal text-white">{p.title}</h3>
            {p.originalIdea && p.originalIdea !== p.title && <p className="mt-1 line-clamp-2 text-sm text-white/55">{p.originalIdea}</p>}
            <p className="mt-2 text-xs text-white/45">{p.paperCount} papers · {p.gapCount} gaps · updated {formatDate(p.updatedAt)}</p>
          </div>
          <Link to={`/projects/${p.id}`}
            className="btn-aurora group inline-flex h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold text-night no-underline">
            Open workspace <ArrowRight aria-hidden size={15} className="transition-transform duration-300 group-hover:translate-x-1" />
          </Link>
        </div>
        <div className="scroll-dark mt-6 overflow-x-auto pb-1">
          <div className="min-w-[32rem]"><StageStepper items={stepperItems(p)} currentId={pr.current?.id} label={`Journey of ${p.title}`} /></div>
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
