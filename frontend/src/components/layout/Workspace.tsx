import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { AlertTriangle, ChevronRight, FolderKanban, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Plus, Search, X } from 'lucide-react'
import { Logo } from '../Logo'
import { useAuth } from '@/store/auth'
import { describeError, listProjects } from '@/api/client'
import { demoEnabled, setDemo } from '@/api/demo'
import type { ProjectSummary } from '@/types'
import { groupProjects } from '@/lib/projectGroups'
import { SidebarProjectItem } from './SidebarProjectItem'

export interface WorkspaceContext {
  projects: ProjectSummary[] | null
  refresh: () => void
  /** What the user typed in the search box; pages and the sidebar list narrow to it. */
  query: string
  /** Keep the breadcrumb current after a project rename. */
  setProjectTitle: (title: string | null) => void
  /** The tab the open project page is showing, so the sidebar can highlight it even when the address names none. */
  setProjectTab?: (tab: string | null) => void
  /** Keep the sidebar list and breadcrumb in sync when a project title changes. */
  syncProjectTitle: (id: string, title: string) => void
}

const matches = (p: ProjectSummary, q: string) => !q.trim() || `${p.title} ${p.originalIdea} ${p.domain}`.toLowerCase().includes(q.trim().toLowerCase())

/** Pinned project ids, kept in this browser only (most recently pinned first). */
const PINNED_KEY = 'seapp.pinned-projects'
function loadPinned(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PINNED_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] }
}
function savePinned(ids: string[]) {
  try { localStorage.setItem(PINNED_KEY, JSON.stringify(ids)) } catch { /* Storage may be unavailable. */ }
}

/** Signed-in frame: sidebar (logo, project search, navigation, account), a small top bar on narrow screens, and the routed page. */
export function Workspace() {
  const { user, isSample, signOut } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [query, setQuery] = useState('')
  const [projectTitle, setProjectTitle] = useState<string | null>(null)
  // The project page still reports its tab; the step views live in the project's own tab bar, not here.
  const [, setProjectTab] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const [pinned, setPinned] = useState<string[]>(loadPinned)
  const updatePinned = useCallback((change: (ids: string[]) => string[]) => {
    setPinned((ids) => { const next = change(ids); savePinned(next); return next })
  }, [])

  const [loadError, setLoadError] = useState<string | null>(null)

  // A failed load is not an empty list: keep what we already have, show the banner, and let the user retry.
  const refresh = useCallback(() => {
    listProjects()
      .then((list) => { setProjects(list); setLoadError(null) })
      .catch((e) => { setProjects((prev) => prev ?? []); setLoadError(describeError(e)) })
  }, [])
  useEffect(refresh, [refresh, pathname])
  useEffect(() => setNavOpen(false), [pathname])
  // The search box lives in the sidebar: bring the sidebar out (drawer on narrow screens, full width when collapsed), then focus it.
  const openSearch = useCallback(() => {
    if (window.matchMedia?.('(max-width: 1023.98px)').matches) setNavOpen(true)
    setSidebarCollapsed(false)
    search.current?.focus()
    requestAnimationFrame(() => search.current?.focus())
  }, [])
  // Ctrl/Cmd+K jumps to the search box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openSearch])

  const openId = pathname.match(/^\/projects\/([^/]+)/)?.[1]
  const syncProjectTitle = useCallback((id: string, title: string) => {
    setProjects((prev) => {
      if (!prev) return prev
      let changed = false
      const next = prev.map((p) => {
        if (p.id !== id || p.title === title) return p
        changed = true
        return { ...p, title }
      })
      return changed ? next : prev
    })
    if (id === openId) setProjectTitle(title)
  }, [openId])

  const open = projects?.find((p) => p.id === openId)
  const shown = useMemo(() => (projects ?? []).filter((p) => matches(p, query)), [projects, query])
  // Pinned first, then by last update (Today, Previous 7 days, …).
  const groups = useMemo(() => groupProjects(shown, pinned), [shown, pinned])
  const openTitle = (openId ? projectTitle : null) ?? open?.title

  return (
    <div className="on-light relative flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-ink">
        Skip to content
      </a>
      {/* Narrow screens only: on wide screens the sidebar carries the logo, search and account. */}
      <header className="top-line relative z-40 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 lg:hidden">
        <button type="button" aria-label={navOpen ? 'Close menu' : 'Open menu'} aria-expanded={navOpen} aria-controls="workspace-sidebar"
          onClick={() => setNavOpen((o) => !o)}
          className="inline-flex size-10 items-center justify-center rounded-full text-ink transition-colors hover:bg-sunken">
          {navOpen ? <X aria-hidden size={20} /> : <Menu aria-hidden size={20} />}
        </button>
        <Link to="/projects" aria-label="Scholia home" className="flex shrink-0 items-center rounded-md no-underline">
          <Logo />
        </Link>
        <nav aria-label="Breadcrumb" className="ml-1 flex min-w-0 flex-1 items-center gap-1 text-sm text-ink-faint">
          {openTitle ? (
            <>
              <Link to="/projects" className="hidden text-ink-faint no-underline hover:text-ink sm:inline">Projects</Link>
              <ChevronRight aria-hidden size={14} className="hidden shrink-0 sm:block" />
              <span aria-current="page" title={openTitle} className="truncate font-medium text-ink">{openTitle}</span>
            </>
          ) : <span aria-current="page" className="font-medium text-ink">Projects</span>}
        </nav>
      </header>

      <div className="relative z-10 flex min-h-0 flex-1">
        <aside id="workspace-sidebar" aria-label="Workspace sidebar" data-collapsed={sidebarCollapsed} className={clsx(
          'workspace-sidebar absolute inset-y-0 left-0 z-30 flex w-72 shrink-0 flex-col sidebar-dark lg:static lg:translate-x-0',
          sidebarCollapsed && 'sidebar-compact',
          !navOpen && 'max-lg:invisible',
          navOpen ? 'translate-x-0' : '-translate-x-full')}>
          <div className="flex h-14 shrink-0 items-center gap-2 px-4 lg:h-16">
            <Link to="/projects" className="group flex min-w-0 items-center gap-2 rounded-md font-semibold text-white no-underline">
              <Logo className="rounded-lg bg-white p-0.5 transition-transform duration-500 group-hover:rotate-[-8deg]" />
              <span className="sidebar-label font-serif text-lg">Scholia</span>
            </Link>
          </div>
          {demoEnabled() && (
            <p className="sidebar-label mx-3 mb-1 flex items-center justify-between gap-2 rounded-full bg-white/15 py-0.5 pl-3 pr-1 text-xs font-medium text-white"
              title="Everything here is made up and lives in memory. Nothing is saved.">
              Sample data
              <button type="button" onClick={() => { setDemo(false); window.location.assign(isSample ? '/' : '/projects') }}
                className="rounded-full px-2 py-0.5 text-[0.7rem] text-white/85 transition-colors hover:bg-white/20 hover:text-white">Exit</button>
            </p>
          )}
          <div className="space-y-2 p-3">
            <Link to="/projects" state={{ focusIdea: Date.now() }}
              title="Describe a new research idea" aria-label="New project"
              className="sidebar-new sidebar-cta group flex h-11 items-center justify-center gap-2 rounded-full text-sm font-semibold no-underline transition-[transform,background-color] duration-200 active:translate-y-0">
              <Plus aria-hidden size={16} strokeWidth={2.75} className="shrink-0 transition-transform duration-300 group-hover:rotate-90" />
              <span className="sidebar-label whitespace-nowrap">New project</span>
            </Link>
            <label className="sidebar-search relative block">
              <Search aria-hidden size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/70" />
              <input ref={search} type="search" aria-label="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search projects"
                onKeyDown={(e) => { if (e.key === 'Enter' && pathname !== '/projects') navigate('/projects') }}
                className="h-10 w-full rounded-xl border border-white/25 bg-white/10 pl-9 pr-14 text-sm text-white outline-none transition-colors placeholder:text-white/65 focus:border-white focus:bg-white/20" />
              <kbd aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-white/30 px-1.5 py-px font-mono text-[0.65rem] text-white/70">Ctrl K</kbd>
            </label>
            <button type="button" title="Search projects (Ctrl K)" onClick={openSearch}
              className="sidebar-search-icon hidden h-10 w-full items-center justify-center rounded-xl text-white/90 transition-colors hover:bg-white/15 hover:text-white">
              <Search aria-hidden size={17} /><span className="sr-only">Open project search</span>
            </button>
          </div>

          <div className="sidebar-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-4">
            <nav aria-label="Your projects">
              {/* One row for the project list page and the section's count (was a separate "Projects" link + heading). */}
              <Link to="/projects" title="All projects" aria-label="All projects" aria-current={pathname === '/projects' ? 'page' : undefined}
                className={clsx('flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm no-underline transition-colors',
                  pathname === '/projects' ? 'bg-white font-semibold text-brand shadow-sm' : 'text-white/90 hover:bg-white/15 hover:text-white')}>
                <FolderKanban aria-hidden size={17} className="shrink-0" />
                <span className="sidebar-label flex-1 truncate">All projects</span>
                {projects && <span className="sidebar-label tabular rounded-full bg-white/20 px-1.5 text-xs text-white"
                  title={query ? `${shown.length} of ${projects.length} match your search` : undefined}>
                  {query ? `${shown.length}/${projects.length}` : projects.length}
                </span>}
              </Link>
              {!projects && <div className="mt-3 space-y-2 px-1"><div className="h-9 animate-pulse rounded-xl bg-white/15" /><div className="h-9 animate-pulse rounded-xl bg-white/15" /></div>}
              {groups.map((g) => (
                <section key={g.key} aria-labelledby={`sidebar-group-${g.key}`} className="mt-4">
                  <h2 id={`sidebar-group-${g.key}`} className="sidebar-heading flex h-7 items-center px-3 font-mono text-[0.68rem] font-normal uppercase tracking-[0.1em] text-white/70">{g.label}</h2>
                  <ul className="stagger space-y-0.5">
                    {g.projects.map((p) => (
                      <SidebarProjectItem key={p.id} project={p} active={p.id === openId} pinned={g.key === 'pinned'}
                        onTogglePin={() => updatePinned((ids) => ids.includes(p.id) ? ids.filter((x) => x !== p.id) : [p.id, ...ids])}
                        onDeleted={() => updatePinned((ids) => ids.filter((x) => x !== p.id))}
                        onChanged={refresh} />
                    ))}
                  </ul>
                </section>
              ))}
              {projects && shown.length === 0 && <p className="sidebar-label mt-3 px-3 text-sm text-white/70">{query ? 'No project matches your search.' : loadError ? 'Projects could not be loaded.' : 'No projects yet.'}</p>}
            </nav>
          </div>

          {user && (
            <div className="sidebar-user flex shrink-0 items-center gap-2 border-t border-white/20 px-3 py-2">
              <span aria-hidden title={user.email} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white text-sm font-semibold text-brand">
                {user.name.charAt(0).toUpperCase()}
              </span>
              <span className="sidebar-label min-w-0 flex-1 truncate text-sm text-white/90" title={user.email}>{user.name}</span>
              <button type="button" onClick={() => { signOut(); navigate('/') }} aria-label="Sign out" title="Sign out"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white">
                <LogOut aria-hidden size={16} />
              </button>
            </div>
          )}
          <div className="hidden shrink-0 border-t border-white/20 p-2 lg:block">
            <button type="button" aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!sidebarCollapsed} aria-controls="workspace-sidebar"
              onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
              className="flex h-10 w-full items-center gap-3 overflow-hidden rounded-xl px-[18px] text-sm text-white/90 transition-colors hover:bg-white/15 hover:text-white">
              {sidebarCollapsed ? <PanelLeftOpen aria-hidden size={18} className="shrink-0" /> : <PanelLeftClose aria-hidden size={18} className="shrink-0" />}
              <span className="sidebar-label whitespace-nowrap">Collapse sidebar</span>
            </button>
          </div>
        </aside>
        {navOpen && <button type="button" aria-label="Close menu" onClick={() => setNavOpen(false)}
          className="absolute inset-0 z-20 bg-ink/40 lg:hidden" />}

        <main id="main" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {loadError && (
            <div role="alert" className="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
              <AlertTriangle aria-hidden size={16} className="shrink-0" />
              <span className="min-w-0 flex-1">Couldn't load your projects. {loadError}</span>
              <button type="button" onClick={refresh}
                className="rounded-md border border-red-300 bg-white px-3 py-1 font-medium text-red-800 transition-colors hover:bg-red-100">Retry</button>
            </div>
          )}
          <Outlet context={{ projects, refresh, query, setProjectTitle, setProjectTab, syncProjectTitle } satisfies WorkspaceContext} />
        </main>
      </div>
    </div>
  )
}
