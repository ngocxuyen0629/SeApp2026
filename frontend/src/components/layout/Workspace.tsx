import { useCallback, useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { LogOut, Menu, Plus, X } from 'lucide-react'
import { Logo } from '../Logo'
import { useAuth } from '@/store/auth'
import { listProjects } from '@/api/client'
import { demoEnabled, setDemo } from '@/api/demo'
import type { ProjectSummary } from '@/types'

export interface WorkspaceContext {
  projects: ProjectSummary[] | null
  refresh: () => void
}

/** Signed-in frame: night backdrop with drifting aurora, a slim project list, and the routed page. */
export function Workspace() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [navOpen, setNavOpen] = useState(false)

  const refresh = useCallback(() => { listProjects().then(setProjects).catch(() => setProjects([])) }, [])
  useEffect(refresh, [refresh, pathname])
  useEffect(() => setNavOpen(false), [pathname])

  return (
    <div className="theme-bright on-dark relative flex h-dvh flex-col overflow-hidden bg-night text-white">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-night">
        Skip to content
      </a>
      <header className="relative z-40 flex h-14 shrink-0 items-center gap-2 px-3 lg:px-5">
        <button type="button" aria-label={navOpen ? 'Close project list' : 'Open project list'} aria-expanded={navOpen}
          onClick={() => setNavOpen((o) => !o)}
          className="inline-flex size-10 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 lg:hidden">
          {navOpen ? <X aria-hidden size={20} /> : <Menu aria-hidden size={20} />}
        </button>
        <Link to="/projects" className="group flex items-center gap-2 rounded-md font-semibold text-white no-underline">
          <Logo className="transition-transform duration-500 group-hover:rotate-[-8deg] group-hover:scale-110" />
          <span className="font-serif text-lg">SEApp</span>
        </Link>
        {demoEnabled() && (
          <span className="ml-2 hidden items-center gap-1 rounded-full border border-peach/30 bg-peach/10 py-0.5 pl-2.5 pr-1 text-xs font-medium text-peach sm:inline-flex"
            title="Everything here is made up and lives in memory. Nothing is saved.">
            Sample data
            <button type="button" onClick={() => { setDemo(false); window.location.assign('/projects') }}
              className="rounded-full px-2 py-0.5 text-[0.7rem] text-peach/80 transition-colors hover:bg-peach/20 hover:text-peach">Exit</button>
          </span>
        )}
        {user && (
          <div className="ml-auto flex items-center gap-1.5">
            <span className="hidden max-w-48 truncate text-sm text-white/70 md:inline" title={user.email}>{user.name}</span>
            <span aria-hidden className="line-aurora flex size-8 items-center justify-center rounded-full text-sm font-semibold text-night">
              {user.name.charAt(0).toUpperCase()}
            </span>
            <button type="button" onClick={() => { signOut(); navigate('/') }} aria-label="Sign out" title="Sign out"
              className="inline-flex size-10 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white">
              <LogOut aria-hidden size={16} />
            </button>
          </div>
        )}
      </header>

      <div className="relative z-10 flex min-h-0 flex-1">
        <aside className={clsx(
          'glass absolute inset-y-0 left-0 z-30 flex w-72 flex-col rounded-tr-3xl border-l-0 border-b-0 bg-night/90 transition-transform duration-300 [transition-timing-function:var(--ease-out)] lg:static lg:w-64 lg:translate-x-0 lg:bg-white/[0.04]',
          navOpen ? 'translate-x-0' : '-translate-x-full')}>
          <div className="p-3">
            <Link to="/projects" state={{ focusIdea: Date.now() }} aria-current={pathname === '/projects' ? 'page' : undefined}
              title="Describe a new research idea"
              className={clsx(
                'btn-aurora group flex h-12 items-center justify-center gap-2 rounded-full text-sm font-semibold text-night no-underline',
                'shadow-[0_6px_22px_-8px_rgb(255_196_164/0.85)] transition-[transform,box-shadow,background-color] duration-200',
                'hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 active:translate-y-0',
                pathname === '/projects' && 'ring-2 ring-white/60 ring-offset-2 ring-offset-night')}>
              <span aria-hidden className="flex size-6 items-center justify-center rounded-full bg-night/12 transition-transform duration-300 group-hover:rotate-90">
                <Plus size={15} strokeWidth={2.75} />
              </span>
              New project
            </Link>
          </div>
          <nav aria-label="Your projects" className="scroll-dark min-h-0 flex-1 overflow-y-auto px-2 pb-4">
            <p className="px-2.5 pb-2 pt-1 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45">Your projects</p>
            {!projects && <div className="space-y-2 px-1"><div className="skeleton-dark h-9" /><div className="skeleton-dark h-9" /></div>}
            <ul className="stagger space-y-0.5">
              {projects?.map((p) => (
                <li key={p.id}>
                  <NavLink to={`/projects/${p.id}`} title={p.title}
                    className={({ isActive }) => clsx(
                      'relative block truncate rounded-lg px-3 py-2 text-sm no-underline transition-[background-color,color,transform] duration-200 hover:translate-x-0.5',
                      isActive ? 'bg-white/12 font-medium text-white' : 'text-white/65 hover:bg-white/8 hover:text-white')}>
                    {({ isActive }) => (
                      <>
                        {isActive && <span aria-hidden className="line-aurora absolute inset-y-2 left-0 w-0.5 rounded-full" />}
                        {p.title}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
        {navOpen && <button type="button" aria-label="Close project list" onClick={() => setNavOpen(false)}
          className="absolute inset-0 z-20 bg-night/60 lg:hidden" />}

        <main id="main" className="scroll-dark min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Outlet context={{ projects, refresh } satisfies WorkspaceContext} />
        </main>
      </div>
    </div>
  )
}
