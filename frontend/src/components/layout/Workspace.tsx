import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { ChevronRight, FolderOpen, ShieldCheck, LogOut, Menu, Plus, Search, X } from 'lucide-react'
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

/** Signed-in frame: a light sidebar (projects and the open project's sections), a top bar with breadcrumb and search, and the routed page. */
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
  const initial = user?.name.charAt(0).toUpperCase() ?? '?'
  const onHome = pathname === '/projects'

  return (
    <div className="on-light relative flex h-dvh overflow-hidden bg-canvas text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-brand focus:px-3 focus:py-2 focus:text-white">
        Skip to content
      </a>

      <aside className={clsx(
        'absolute inset-y-0 left-0 z-40 flex w-72 flex-col side-wash border-r border-line transition-transform duration-300 [transition-timing-function:var(--ease-out)] lg:static lg:w-64 lg:translate-x-0',
        navOpen ? 'translate-x-0' : '-translate-x-full')}>
        <Link to="/projects" className="group flex h-16 shrink-0 items-center gap-2.5 px-5 text-ink no-underline">
          <Logo className="transition-transform duration-500 group-hover:rotate-[-8deg] group-hover:scale-110" />
          <span className="leading-tight">
            <span className="block font-serif text-lg font-semibold">SEApp</span>
            <span className="block font-mono text-[0.65rem] uppercase tracking-[0.08em] text-ink-faint">Research workspace</span>
          </span>
        </Link>

        <div className="px-4 pb-3 pt-1">
          <Link to="/projects" state={{ focusIdea: Date.now() }} aria-current={onHome ? 'page' : undefined}
            title="Describe a new research idea"
            className="btn-aurora group flex h-11 items-center justify-center gap-2 rounded-lg text-sm font-semibold no-underline shadow-sm transition-[transform,box-shadow,background-color] duration-200 focus-visible:outline-2 focus-visible:outline-offset-2">
            <Plus aria-hidden size={16} strokeWidth={2.5} className="transition-transform duration-300 group-hover:rotate-90" />
            New project
          </Link>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
          <nav aria-label="Workspace">
            <NavLink to="/projects" end
              className={({ isActive }) => clsx(
                'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm no-underline transition-colors',
                isActive ? 'bg-brand-soft font-semibold text-brand shadow-[inset_3px_0_0_var(--color-brand)]' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
              <FolderOpen aria-hidden size={16} />
              <span className="flex-1">Projects</span>
              {projects && <span className="tabular rounded-full bg-sunken px-1.5 text-[0.7rem] text-ink-soft">{projects.length}</span>}
            </NavLink>
          </nav>

          {openId && !nav && (
            <nav aria-label="This project pages" className="mt-4">
              <p className="px-3 pb-1.5 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint">This project</p>
              <ProjectLinks id={openId} />
            </nav>
          )}
          {nav && (
            <nav aria-label="This project" className="mt-4">
              <p className="truncate px-3 pb-1.5 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint" title={nav.title}>This project</p>
              <ul className="space-y-0.5">
                {nav.items.map((it) => {
                  const on = nav.current === it.id
                  return (
                    <li key={it.id}>
                      <button type="button" aria-current={on ? 'page' : undefined} onClick={() => { nav.onPick(it.id); setNavOpen(false) }}
                        className={clsx('flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-colors',
                          on ? 'bg-brand-soft font-semibold text-brand shadow-[inset_3px_0_0_var(--color-brand)]' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
                        <it.icon aria-hidden size={16} className={on ? 'text-brand' : 'text-ink-faint'} />
                        <span className="flex-1">{it.label}</span>
                        {it.count > 0 && <span className={clsx('tabular rounded-full px-1.5 text-[0.7rem]', on ? 'bg-white text-brand' : 'bg-sunken text-ink-soft')}>{it.count}</span>}
                      </button>
                    </li>
                  )
                })}
              </ul>
              {openId && <ProjectLinks id={openId} />}
            </nav>
          )}

          <nav aria-label="Your projects" className="mt-4">
            <p className="px-3 pb-1.5 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint">Recent projects</p>
            {!projects && <div className="space-y-2 px-1"><div className="skeleton h-8" /><div className="skeleton h-8" /></div>}
            <ul className="space-y-0.5">
              {shown.map((p) => (
                <li key={p.id}>
                  <NavLink to={`/projects/${p.id}`} title={p.title}
                    className={({ isActive }) => clsx(
                      'block truncate rounded-lg px-3 py-1.5 text-[0.82rem] no-underline transition-colors',
                      isActive ? 'bg-brand-soft font-medium text-brand' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
                    {p.title}
                  </NavLink>
                </li>
              ))}
            </ul>
            {projects && shown.length === 0 && <p className="px-3 text-sm text-ink-faint">{query ? 'No project matches your search.' : 'No projects yet.'}</p>}
          </nav>
        </div>

        {user && (
          <div className="flex shrink-0 items-center gap-2.5 border-t border-line p-3">
            <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-grad text-sm font-semibold">{initial}</span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-medium text-ink" title={user.email}>{user.name}</span>
              <span className="block truncate text-xs text-ink-faint">{user.email}</span>
            </span>
            <button type="button" onClick={() => { signOut(); navigate('/') }} aria-label="Sign out" title="Sign out"
              className="inline-flex size-9 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sunken hover:text-ink">
              <LogOut aria-hidden size={16} />
            </button>
          </div>
        )}
      </aside>
      {navOpen && <button type="button" aria-label="Close menu" onClick={() => setNavOpen(false)} className="absolute inset-0 z-30 bg-ink/40 lg:hidden" />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="top-line relative z-20 flex h-16 shrink-0 items-center gap-3 border-b border-line bg-surface px-3 lg:px-6">
          <button type="button" aria-label={navOpen ? 'Close menu' : 'Open menu'} aria-expanded={navOpen}
            onClick={() => setNavOpen((o) => !o)}
            className="inline-flex size-10 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sunken lg:hidden">
            {navOpen ? <X aria-hidden size={20} /> : <Menu aria-hidden size={20} />}
          </button>

          <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1.5 text-sm text-ink-faint sm:flex">
            <Link to="/projects" className="font-medium text-ink no-underline hover:text-brand">SEApp</Link>
            <ChevronRight aria-hidden size={14} className="shrink-0" />
            <Link to="/projects" className="text-ink-faint no-underline hover:text-brand">Workspace</Link>
            <ChevronRight aria-hidden size={14} className="shrink-0" />
            {open ? (
              <>
                <Link to="/projects" className="text-ink-faint no-underline hover:text-brand">Projects</Link>
                <ChevronRight aria-hidden size={14} className="shrink-0" />
                <span aria-current="page" className="truncate font-medium text-ink">{open.title}</span>
              </>
            ) : <span aria-current="page" className="font-medium text-ink">Projects</span>}
          </nav>
          {demoEnabled() && (
            <span className="hidden items-center gap-1 rounded-full border border-warn/25 bg-warn-bg py-0.5 pl-2.5 pr-1 text-xs font-medium text-warn md:inline-flex"
              title="Everything here is made up and lives in memory. Nothing is saved.">
              Sample data
              <button type="button" onClick={() => { setDemo(false); window.location.assign('/projects') }}
                className="rounded-full px-2 py-0.5 text-[0.7rem] transition-colors hover:bg-warn/10">Exit</button>
            </span>
          )}

          <div className="ml-auto flex items-center gap-2">
            <label className="relative hidden md:block">
              <Search aria-hidden size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
              <input ref={search} type="search" aria-label="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search projects, topics"
                onKeyDown={(e) => { if (e.key === 'Enter' && pathname !== '/projects') navigate('/projects') }}
                className="h-10 w-64 rounded-lg border border-line bg-canvas pl-9 pr-14 text-sm text-ink outline-none transition-[border-color,background-color,width] duration-200 placeholder:text-ink-faint focus:w-80 focus:border-brand focus:bg-surface" />
              <kbd aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-line px-1.5 py-px font-mono text-[0.65rem] text-ink-faint">Ctrl K</kbd>
            </label>
            <Link to="/projects" state={{ focusIdea: Date.now() }}
              className="btn-aurora inline-flex h-10 items-center gap-1.5 rounded-lg px-4 text-sm font-semibold no-underline">
              <Plus aria-hidden size={15} strokeWidth={2.5} /> <span className="max-sm:sr-only">New project</span>
            </Link>
          </div>
        </header>

        <main id="main" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Outlet context={{ projects, refresh, query, setProjectNav } satisfies WorkspaceContext} />
        </main>
      </div>
    </div>
  )
}

/** Pages of the open project that are not tabs of the chat page. */
function ProjectLinks({ id }: { id: string }) {
  return (
    <ul className="mt-0.5 space-y-0.5">
      <li>
        <NavLink to={`/projects/${id}/evidence`}
          className={({ isActive }) => clsx('flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm no-underline transition-colors',
            isActive ? 'bg-brand-soft font-semibold text-brand shadow-[inset_3px_0_0_var(--color-brand)]' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
          <ShieldCheck aria-hidden size={16} /> Evidence &amp; history
        </NavLink>
      </li>
    </ul>
  )
}
