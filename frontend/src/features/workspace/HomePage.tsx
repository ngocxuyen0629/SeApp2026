import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import { ArrowRight, ArrowUp } from 'lucide-react'
import { createProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { SplitText } from '@/components/motion/SplitText'
import { Magnetic } from '@/components/motion/Magnetic'
import { SpotCard } from '@/components/motion/Spotlight'
import { useAuth } from '@/store/auth'
import { formatDate } from '@/lib/labels'

const EXAMPLES = [
  'How can AI help students learn programming?',
  'Effects of sleep on memory in teenagers',
  'Explainable AI for medical imaging',
]

/** The first screen after sign-in: one question, one box. */
export function HomePage() {
  const { user } = useAuth()
  const { projects, refresh } = useOutletContext<WorkspaceContext>()
  const navigate = useNavigate()
  const [idea, setIdea] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const { key } = useLocation()
  // Arriving here (or pressing "New project" again while here) puts the cursor in the idea box
  useEffect(() => { box.current?.focus() }, [key])

  const start = async (text: string) => {
    if (!text.trim()) return
    try {
      const p = await createProject(text)
      refresh()
      navigate(`/projects/${p.id}`)
    } catch { /* stay on the page so the idea is not lost */ }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); start(idea) }

  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center px-4 py-12">
      <div className="hero-stagger text-center">
        <p className="font-mono text-xs uppercase tracking-[0.12em] text-white/50">{user ? `Hi ${user.name}` : 'Welcome'}</p>
        <SplitText as="h1" text="What do you want to *research?*" emClassName="text-peach italic"
          className="mt-3 font-display text-[clamp(2.5rem,6vw,4.25rem)] leading-[1.02] tracking-[-0.02em] text-balance text-white" />
        <p className="mx-auto mt-4 max-w-md text-balance text-sm text-white/60">
          Describe it in a sentence, even a rough one. I will ask a few questions, find papers and look for gaps.
        </p>
      </div>

      <form onSubmit={submit} className="glow-ring mt-9 [animation:seapp-rise_0.9s_var(--ease-out)_0.3s_both]">
        <div className="rounded-[1.2rem] bg-night p-2.5">
          <label htmlFor="idea" className="sr-only">Your research idea</label>
          <textarea id="idea" ref={box} rows={3} value={idea} onChange={(e) => setIdea(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); start(idea) } }}
            placeholder="e.g. How can AI help university students learn programming?"
            className="w-full resize-none bg-transparent px-3 py-2 text-base text-white outline-none placeholder:text-white/35" />
          <div className="flex items-center justify-between px-2 pb-0.5">
            <span className="hidden text-xs text-white/35 sm:inline">Enter to start · Shift+Enter for a new line</span>
            <Magnetic className="ml-auto" strength={0.25}>
              <button type="submit" disabled={!idea.trim()} aria-label="Start"
                className="btn-aurora inline-flex size-11 items-center justify-center rounded-full text-night disabled:opacity-30">
                <ArrowUp aria-hidden size={18} strokeWidth={2.5} />
              </button>
            </Magnetic>
          </div>
        </div>
      </form>

      <ul className="stagger mt-5 flex flex-wrap justify-center gap-2">
        {EXAMPLES.map((e) => (
          <li key={e}>
            <button type="button" onClick={() => { setIdea(e); box.current?.focus() }}
              className="glass rounded-full px-3.5 py-1.5 text-sm text-white/70 transition-[transform,background-color,color] duration-200 hover:-translate-y-0.5 hover:bg-white/12 hover:text-white active:scale-95">
              {e}
            </button>
          </li>
        ))}
      </ul>

      {projects && projects.length > 0 && (
        <section aria-labelledby="recent" className="mt-14">
          <h2 id="recent" className="mb-3 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45">Continue where you left off</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {projects.slice(0, 4).map((p, i) => (
              <li key={p.id} className="card-in" style={{ '--i': i } as React.CSSProperties}>
                <SpotCard className="glass group h-full rounded-2xl transition-transform duration-300 hover:-translate-y-1">
                  <Link to={`/projects/${p.id}`} className="flex h-full flex-col gap-2 p-4 text-white no-underline">
                    <span className="line-clamp-2 text-sm font-medium">{p.title}</span>
                    <span className="mt-auto flex items-center justify-between text-xs text-white/45">
                      {formatDate(p.updatedAt)}
                      <ArrowRight aria-hidden size={14} className="transition-transform duration-300 group-hover:translate-x-1 group-hover:text-peach" />
                    </span>
                  </Link>
                </SpotCard>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
