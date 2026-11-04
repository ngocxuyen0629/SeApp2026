import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { ChevronRight, LogOut, Menu, Plus, Search, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Logo } from '../Logo'
import { useAuth } from '@/store/auth'
import { listProjects, type ResultsTab } from '@/api/client'
import { demoEnabled, setDemo } from '@/api/demo'
import type { ProjectSummary } from '@/types'

/** What the open project offers in the sidebar: one entry per results tab, with how much is in it. */
export interface ProjectNav {
  title: string
  current: ResultsTab
  items: { id: ResultsTab; label: string; icon: LucideIcon; count: number }[]
  onPick: (tab: ResultsTab) => void
}

export interface WorkspaceContext {
  projects: ProjectSummary[] | null
  refresh: () => void
  /** What the user typed in the search box; pages and the sidebar list narrow to it. */
  query: string
  /** A project page registers its navigation here so the sidebar can show it (null when it leaves). */
  setProjectNav: (nav: ProjectNav | null) => void
}

const matches = (p: ProjectSummary, q: string) => !q.trim() || `${p.title} ${p.originalIdea} ${p.domain}`.toLowerCase().includes(q.trim().toLowerCase())

/** Signed-in frame: night backdrop, a top bar with breadcrumb and search, a sidebar with the open project's sections, and the routed page. */
export function Workspace() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [projectNav, setProjectNav] = useState<ProjectNav | null>(null)
  const search = useRef<HTMLInputElement>(null)

  const refresh = useCallback(() => { listProjects().then(setProjects).catch(() => setProjects([])) }, [])
  useEffect(refresh, [refresh, pathname])
  useEffect(() => setNavOpen(false), [pathname])
  // Ctrl/Cmd+K jumps to the search box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search.current?.focus() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const openId = pathname.match(/^\/projects\/([^/]+)/)?.[1]
  const open = projects?.find((p) => p.id === openId)
  const shown = useMemo(() => (projects ?? []).filter((p) => matches(p, query)), [projects, query])
  // The nav belongs to the open project; once the user is elsewhere it must not linger
  const nav = openId ? projectNav : null

  return (
    <div className="theme-bright on-dark relative flex h-dvh flex-col overflow-hidden bg-night text-white">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-night">
        Skip to content
      </a>
      <header className="relative z-40 flex h-14 shrink-0 items-center gap-2 px-3 lg:px-5">
        <button type="button" aria-label={navOpen ? 'Close menu' : 'Open menu'} aria-expanded={navOpen}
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

        <nav aria-label="Breadcrumb" className="ml-3 hidden min-w-0 items-center gap-1 text-sm text-white/50 xl:flex">
          <Link to="/projects" className="text-white/50 no-underline hover:text-white">Workspace</Link>
          <ChevronRight aria-hidden size={14} className="shrink-0" />
          {open ? (
            <>
              <Link to="/projects" className="text-white/50 no-underline hover:text-white">Projects</Link>
              <ChevronRight aria-hidden size={14} className="shrink-0" />
              <span aria-current="page" className="truncate font-medium text-white/85">{open.title}</span>
            </>
          ) : <span aria-current="page" className="font-medium text-white/85">Projects</span>}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <label className="relative hidden md:block">
            <Search aria-hidden size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
            <input ref={search} type="search" aria-label="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search projects"
              onKeyDown={(e) => { if (e.key === 'Enter' && pathname !== '/projects') navigate('/projects') }}
              className="h-9 w-56 rounded-full border border-white/12 bg-white/[0.06] pl-9 pr-12 text-sm text-white outline-none transition-[border-color,background-color,width] duration-200 placeholder:text-white/35 focus:w-72 focus:border-peach/60 focus:bg-white/10 lg:w-64 lg:focus:w-80" />
            <kbd aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-white/15 px-1.5 py-px font-mono text-[0.65rem] text-white/35">Ctrl K</kbd>
          </label>
          {user && (
            <div className="flex items-center gap-1.5">
              <span className="hidden max-w-48 truncate text-sm text-white/70 lg:inline" title={user.email}>{user.name}</span>
              <span aria-hidden className="line-aurora flex size-8 items-center justify-center rounded-full text-sm font-semibold text-night">
                {user.name.charAt(0).toUpperCase()}
              </span>
              <button type="button" onClick={() => { signOut(); navigate('/') }} aria-label="Sign out" title="Sign out"
                className="inline-flex size-10 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white">
                <LogOut aria-hidden size={16} />
              </button>
            </div>
          )}
        </div>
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

          <div className="scroll-dark min-h-0 flex-1 overflow-y-auto px-2 pb-4">
            {nav && (
              <nav aria-label="This project" className="mb-4">
                <p className="truncate px-2.5 pb-2 pt-1 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45" title={nav.title}>This project</p>
                <ul className="space-y-0.5">
                  {nav.items.map((it) => {
                    const on = nav.current === it.id
                    return (
                      <li key={it.id}>
                        <button type="button" aria-current={on ? 'page' : undefined} onClick={() => { nav.onPick(it.id); setNavOpen(false) }}
                          className={clsx('relative flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-[background-color,color] duration-200',
                            on ? 'bg-white/12 font-medium text-white' : 'text-white/65 hover:bg-white/8 hover:text-white')}>
                          {on && <span aria-hidden className="line-aurora absolute inset-y-2 left-0 w-0.5 rounded-full" />}
                          <it.icon aria-hidden size={16} className={on ? 'text-peach' : 'text-white/50'} />
                          <span className="flex-1">{it.label}</span>
                          {it.count > 0 && <span className="tabular rounded-full bg-white/10 px-1.5 text-[0.7rem] text-white/70">{it.count}</span>}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </nav>
            )}

            <nav aria-label="Your projects">
              <p className="flex items-center justify-between px-2.5 pb-2 pt-1 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/45">
                <span>Your projects</span>
                {projects && <span className="tabular rounded-full bg-white/10 px-1.5 text-white/60">{shown.length}</span>}
              </p>
              {!projects && <div className="space-y-2 px-1"><div className="skeleton-dark h-9" /><div className="skeleton-dark h-9" /></div>}
              <ul className="stagger space-y-0.5">
                {shown.map((p) => (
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
              {projects && shown.length === 0 && <p className="px-3 text-sm text-white/45">{query ? 'No project matches your search.' : 'No projects yet.'}</p>}
            </nav>
          </div>
        </aside>
        {navOpen && <button type="button" aria-label="Close menu" onClick={() => setNavOpen(false)}
          className="absolute inset-0 z-20 bg-night/60 lg:hidden" />}

        <main id="main" className="scroll-dark min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Outlet context={{ projects, refresh, query, setProjectNav } satisfies WorkspaceContext} />
        </main>
      </div>
    </div>
  )
}
