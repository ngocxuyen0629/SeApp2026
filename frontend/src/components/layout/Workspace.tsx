import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { AlertTriangle, Check, ChevronRight, FileText, FolderKanban, FolderOpen, Lightbulb, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Search, ShieldCheck, Table2, X } from 'lucide-react'
import { Logo } from '../Logo'
import { useAuth } from '@/store/auth'
import { describeError, listProjects, renameProject } from '@/api/client'
import { demoEnabled, setDemo } from '@/api/demo'
import type { ProjectSummary } from '@/types'

export interface WorkspaceContext {
  projects: ProjectSummary[] | null
  refresh: () => void
  /** What the user typed in the search box; pages and the sidebar list narrow to it. */
  query: string
  /** Keep the breadcrumb current after a project rename. */
  setProjectTitle: (title: string | null) => void
  /** Keep the sidebar list and breadcrumb in sync when a project title changes. */
  syncProjectTitle: (id: string, title: string) => void
}

/** Shortcuts to the parts of the open project (the same ?tab= the project page reads). */
const PROJECT_LINKS: { tab: string; also?: string; label: string; icon: typeof FileText }[] = [
  { tab: 'papers', label: 'Literature library', icon: FileText },
  { tab: 'matrix', label: 'Research matrix', icon: Table2 },
  { tab: 'gaps', also: 'directions', label: 'Gaps & directions', icon: Lightbulb },
]

const matches = (p: ProjectSummary, q: string) => !q.trim() || `${p.title} ${p.originalIdea} ${p.domain}`.toLowerCase().includes(q.trim().toLowerCase())

/** Signed-in frame: breadcrumb, project search and navigation, and the routed page. */
export function Workspace() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()
  const { pathname, search: queryString } = useLocation()
  const search2 = useMemo(() => new URLSearchParams(queryString), [queryString])
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [query, setQuery] = useState('')
  const [projectTitle, setProjectTitle] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)

  const [loadError, setLoadError] = useState<string | null>(null)

  // A failed load is not an empty list: keep what we already have, show the banner, and let the user retry.
  const refresh = useCallback(() => {
    listProjects()
      .then((list) => { setProjects(list); setLoadError(null) })
      .catch((e) => { setProjects((prev) => prev ?? []); setLoadError(describeError(e)) })
  }, [])
  useEffect(refresh, [refresh, pathname])
  useEffect(() => setNavOpen(false), [pathname])
  useEffect(() => { if (sidebarCollapsed) { setRenamingId(null); setRenameError(null) } }, [sidebarCollapsed])
  // Ctrl/Cmd+K jumps to the search box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search.current?.focus() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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

  const startRename = (p: ProjectSummary) => {
    setRenamingId(p.id)
    setRenameDraft(p.title)
    setRenameError(null)
  }
  const cancelRename = () => {
    setRenamingId(null)
    setRenameError(null)
  }
  const submitRename = async (p: ProjectSummary) => {
    if (renameBusy) return
    const next = renameDraft.trim()
    if (!next || next === p.title) { cancelRename(); return }
    setRenameBusy(true)
    setRenameError(null)
    try {
      await renameProject(p.id, next)
      syncProjectTitle(p.id, next)
      setRenamingId(null)
    } catch (e) {
      setRenameError(describeError(e))
    } finally {
      setRenameBusy(false)
    }
  }
  const open = projects?.find((p) => p.id === openId)
  // The shortcuts point at the open project, or the most recently updated one
  const navId = openId ?? [...(projects ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id
  const shown = useMemo(() => (projects ?? []).filter((p) => matches(p, query)), [projects, query])
  const openTitle = (openId ? projectTitle : null) ?? open?.title

  return (
    <div className="on-light relative flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-ink">
        Skip to content
      </a>
      <header className="top-line relative z-40 flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 lg:px-5">
        <button type="button" aria-label={navOpen ? 'Close menu' : 'Open menu'} aria-expanded={navOpen} aria-controls="workspace-sidebar"
          onClick={() => setNavOpen((o) => !o)}
          className="inline-flex size-10 items-center justify-center rounded-full text-ink transition-colors hover:bg-sunken lg:hidden">
          {navOpen ? <X aria-hidden size={20} /> : <Menu aria-hidden size={20} />}
        </button>
        <Link to="/projects" className="group flex items-center gap-2 rounded-md font-semibold text-ink no-underline">
          <Logo className="transition-transform duration-500 group-hover:rotate-[-8deg] group-hover:scale-110" />
          <span className="font-serif text-lg">SEApp</span>
        </Link>
        {demoEnabled() && (
          <span className="ml-2 hidden items-center gap-1 rounded-full border border-brand/30 bg-brand-soft py-0.5 pl-2.5 pr-1 text-xs font-medium text-brand sm:inline-flex"
            title="Everything here is made up and lives in memory. Nothing is saved.">
            Sample data
            <button type="button" onClick={() => { setDemo(false); window.location.assign('/projects') }}
              className="rounded-full px-2 py-0.5 text-[0.7rem] text-brand/80 transition-colors hover:bg-brand-soft hover:text-brand">Exit</button>
          </span>
        )}

        <nav aria-label="Breadcrumb" className="ml-1 flex min-w-0 flex-1 items-center gap-1 text-sm text-ink-faint lg:ml-3">
          <Link to="/projects" className="hidden text-ink-faint no-underline hover:text-ink xl:inline">Workspace</Link>
          <ChevronRight aria-hidden size={14} className="hidden shrink-0 xl:block" />
          {openTitle ? (
            <>
              <Link to="/projects" className="hidden text-ink-faint no-underline hover:text-ink xl:inline">Projects</Link>
              <ChevronRight aria-hidden size={14} className="hidden shrink-0 xl:block" />
              <span aria-current="page" title={openTitle} className="truncate font-medium text-ink">{openTitle}</span>
            </>
          ) : <span aria-current="page" className="font-medium text-ink">Projects</span>}
          <div id="project-actions" className="relative shrink-0" />
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Link to="/projects" state={{ focusIdea: Date.now() }}
            className="btn-aurora hidden h-10 items-center gap-1.5 whitespace-nowrap rounded-lg px-4 text-sm font-semibold no-underline md:inline-flex">
            <Plus aria-hidden size={15} strokeWidth={2.5} /> New project
          </Link>
          <label className="relative hidden lg:block">
            <Search aria-hidden size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
            <input ref={search} type="search" aria-label="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search projects"
              onKeyDown={(e) => { if (e.key === 'Enter' && pathname !== '/projects') navigate('/projects') }}
              className="h-10 w-56 rounded-lg border border-line bg-canvas pl-9 pr-14 text-sm text-ink outline-none transition-[border-color,background-color,width] duration-200 placeholder:text-ink-faint focus:w-72 focus:border-brand focus:bg-surface xl:w-64 xl:focus:w-80" />
            <kbd aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-line px-1.5 py-px font-mono text-[0.65rem] text-ink-faint">Ctrl K</kbd>
          </label>
          {user && (
            <div className="flex items-center gap-1.5">
              <span className="hidden max-w-48 truncate text-sm text-ink-soft lg:inline" title={user.email}>{user.name}</span>
              <span aria-hidden className="bg-grad flex size-8 items-center justify-center rounded-full text-sm font-semibold">
                {user.name.charAt(0).toUpperCase()}
              </span>
              <button type="button" onClick={() => { signOut(); navigate('/') }} aria-label="Sign out" title="Sign out"
                className="inline-flex size-10 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sunken hover:text-ink">
                <LogOut aria-hidden size={16} />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="relative z-10 flex min-h-0 flex-1">
        <aside id="workspace-sidebar" aria-label="Workspace sidebar" data-collapsed={sidebarCollapsed} className={clsx(
          'workspace-sidebar absolute inset-y-0 left-0 z-30 flex w-72 shrink-0 flex-col sidebar-blue lg:static lg:translate-x-0',
          sidebarCollapsed && 'sidebar-compact',
          !navOpen && 'max-lg:invisible',
          navOpen ? 'translate-x-0' : '-translate-x-full')}>
          <div className="p-3">
            <Link to="/projects" state={{ focusIdea: Date.now() }}
              title="Describe a new research idea" aria-label="New project"
              className="sidebar-new sidebar-cta group flex h-11 items-center justify-center gap-2 rounded-full text-sm font-semibold no-underline transition-[transform,background-color] duration-200 active:translate-y-0">
              <Plus aria-hidden size={16} strokeWidth={2.75} className="shrink-0 transition-transform duration-300 group-hover:rotate-90" />
              <span className="sidebar-label whitespace-nowrap">New project</span>
            </Link>
          </div>

          <div className="sidebar-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-4">
            <nav aria-label="Workspace">
              <ul className="space-y-0.5">
                {[
                  { to: '/projects', label: 'Projects', icon: FolderKanban, current: pathname === '/projects', count: projects?.length, off: false },
                  ...PROJECT_LINKS.map((l) => ({
                    to: navId ? `/projects/${navId}?tab=${l.tab}` : '/projects', label: l.label, icon: l.icon,
                    current: !!openId && pathname === `/projects/${openId}` && [l.tab, l.also].includes(search2.get('tab') ?? ''), count: undefined as number | undefined, off: !navId,
                  })),
                  { to: navId ? `/projects/${navId}/evidence` : '/projects', label: 'Evidence & history', icon: ShieldCheck, current: !!openId && pathname === `/projects/${openId}/evidence`, count: undefined as number | undefined, off: !navId },
                ].map((l) => (
                  <li key={l.label}>
                    <Link to={l.to} title={l.off ? `${l.label} (open a project first)` : l.label} aria-label={l.label} aria-current={l.current ? 'page' : undefined}
                      className={clsx('flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm no-underline transition-colors',
                        l.current ? 'bg-white font-semibold text-brand shadow-sm' : 'text-white/90 hover:bg-white/15 hover:text-white')}>
                      <l.icon aria-hidden size={17} className="shrink-0" />
                      <span className="sidebar-label flex-1 truncate">{l.label}</span>
                      {l.count !== undefined && <span className="sidebar-label tabular rounded-full bg-white/20 px-1.5 text-xs text-white">{l.count}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>

            <nav aria-label="Your projects" className="mt-5 border-t border-white/20 pt-4">
              <p className="sidebar-heading flex h-8 items-center justify-between px-2.5 pb-2 pt-1 font-mono text-[0.7rem] uppercase tracking-[0.1em] text-white/70">
                <span>Your projects</span>
                {projects && <span className="tabular rounded-full bg-white/20 px-1.5 text-white">{shown.length}</span>}
              </p>
              {!projects && <div className="space-y-2 px-1"><div className="h-9 animate-pulse rounded-xl bg-white/15" /><div className="h-9 animate-pulse rounded-xl bg-white/15" /></div>}
              <ul className="stagger space-y-0.5">
                {shown.map((p) => (
                  <li key={p.id}>
                    {renamingId === p.id && !sidebarCollapsed ? (
                      <form
                        onSubmit={(e) => { e.preventDefault(); void submitRename(p) }}
                        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); cancelRename() } }}
                        className="sidebar-label rounded-xl bg-white/15 p-1.5"
                      >
                        <div className="flex items-center gap-1">
                          <input
                            aria-label={`Project title for ${p.title}`}
                            value={renameDraft}
                            maxLength={255}
                            autoFocus
                            disabled={renameBusy}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            className="h-7 min-w-0 flex-1 rounded-lg bg-white px-2 text-sm text-ink outline-none ring-2 ring-white/40 focus:ring-white"
                          />
                          <button type="submit" disabled={renameBusy || !renameDraft.trim()} aria-label="Save project title" title="Save"
                            className="sidebar-inline-btn inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-white hover:bg-white/20 disabled:opacity-50">
                            <Check aria-hidden size={14} />
                          </button>
                          <button type="button" disabled={renameBusy} onClick={cancelRename} aria-label="Cancel rename" title="Cancel"
                            className="sidebar-inline-btn inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-white/80 hover:bg-white/20 disabled:opacity-50">
                            <X aria-hidden size={14} />
                          </button>
                        </div>
                        {renameError && <p role="alert" className="mt-1 px-1 text-xs text-red-100">{renameError}</p>}
                      </form>
                    ) : (
                      <div className="group relative flex items-center">
                        <NavLink to={`/projects/${p.id}`} title={p.title} aria-label={p.title}
                          className={({ isActive }) => clsx(
                            'relative flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2 text-sm no-underline transition-[background-color,color] duration-200',
                            !sidebarCollapsed && 'pr-9',
                            isActive ? 'bg-white font-semibold text-brand shadow-sm' : 'text-white/90 hover:bg-white/15 hover:text-white')}>
                          {({ isActive }) => (
                            <>
                              {isActive && <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-transparent" />}
                              <FolderOpen aria-hidden size={16} className="shrink-0 opacity-80" />
                              <span className="sidebar-label truncate">{p.title}</span>
                            </>
                          )}
                        </NavLink>
                        {!sidebarCollapsed && (
                          <button
                            type="button"
                            aria-label={`Rename ${p.title}`}
                            title="Rename project"
                            onClick={() => startRename(p)}
                            className={clsx(
                              'sidebar-inline-btn sidebar-label absolute right-1.5 inline-flex size-7 items-center justify-center rounded-lg opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100',
                              p.id === openId
                                ? 'text-brand/70 hover:bg-brand/10 hover:text-brand'
                                : 'text-white/75 hover:bg-white/20 hover:text-white',
                            )}
                          >
                            <Pencil aria-hidden size={14} />
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {projects && shown.length === 0 && <p className="sidebar-label px-3 text-sm text-white/70">{query ? 'No project matches your search.' : loadError ? 'Projects could not be loaded.' : 'No projects yet.'}</p>}
            </nav>
          </div>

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
          <Outlet context={{ projects, refresh, query, setProjectTitle, syncProjectTitle } satisfies WorkspaceContext} />
        </main>
      </div>
    </div>
  )
}
