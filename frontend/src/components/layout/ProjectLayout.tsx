import { useEffect, useState } from 'react'
import { Link, Outlet, useLocation, useParams } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowLeft, ChevronDown, FolderOpen } from 'lucide-react'
import { ProjectProvider, useProject } from '@/store/project'
import { STAGES, STAGE_STATUS } from '@/lib/labels'
import type { StageId } from '@/types'
import { STAGE_ICON } from '@/components/badges'
import { EmptyState, Skeleton } from '@/components/ui'

export function ProjectLayout() {
  const { projectId = '' } = useParams()
  return (
    <ProjectProvider projectId={projectId}>
      <ProjectFrame />
    </ProjectProvider>
  )
}

/** Which journey stage the current URL belongs to (the reader counts as "Understand"). */
function activeStage(pathname: string, search: string): StageId {
  const seg = pathname.split('/')[3] ?? ''
  if (seg === 'clarify') return 'clarify'
  if (seg === 'papers') return pathname.split('/').length > 4 ? 'understand' : 'literature'
  if (seg === 'matrix') return 'understand'
  if (seg === 'gaps') return search.includes('needs_verification') ? 'validate' : 'gaps'
  if (seg === 'directions') return 'direction'
  return 'idea'
}

function ProjectFrame() {
  const { status, bundle } = useProject()
  const { pathname, search } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => setMenuOpen(false), [pathname, search])

  if (status === 'missing') {
    return (
      <main id="main" className="mx-auto w-full max-w-xl px-4 py-16">
        <EmptyState icon={FolderOpen} title="Project not found"
          action={<Link to="/projects" className="font-medium">Back to all projects</Link>}>
          It may have been deleted, or the link is wrong.
        </EmptyState>
      </main>
    )
  }

  const project = bundle?.project
  const current = activeStage(pathname, search)
  const currentLabel = STAGES.find((s) => s.id === current)!.label

  const nav = (
    <ol className="space-y-0.5">
      {STAGES.map((s, i) => {
        const st = project?.stages.find((x) => x.id === s.id)?.status ?? 'not_started'
        const Icon = STAGE_ICON[st]
        const isActive = s.id === current
        return (
          <li key={s.id}>
            <Link to={s.path || '.'} aria-current={isActive ? 'page' : undefined}
              className={clsx(
                'group flex items-center gap-3 rounded-md px-2.5 py-2 text-sm no-underline transition-colors duration-150',
                isActive ? 'bg-brand-soft text-brand' : 'text-ink hover:bg-sunken')}>
              <Icon aria-hidden size={18} className={clsx('shrink-0', {
                'text-ok': st === 'completed', 'text-warn': st === 'needs_review',
                'text-info': st === 'in_progress', 'text-ink-faint': st === 'not_started',
              })} />
              <span className="min-w-0 flex-1">
                <span className={clsx('block', isActive && 'font-semibold')}>
                  <span className="tabular text-ink-faint">{i + 1}.</span> {s.label}
                </span>
                <span className="block text-xs text-ink-faint">{STAGE_STATUS[st].label}</span>
              </span>
            </Link>
          </li>
        )
      })}
    </ol>
  )

  return (
    <div className="flex flex-1 flex-col lg:flex-row">
      <aside className="border-b border-line bg-surface lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:w-64 lg:shrink-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
        <div className="px-4 pb-3 pt-4 lg:px-3">
          <Link to="/projects" className="inline-flex items-center gap-1 text-xs font-medium text-ink-soft no-underline hover:text-ink">
            <ArrowLeft aria-hidden size={14} /> All projects
          </Link>
          {project
            ? <p className="mt-2 font-display text-[1.35rem] leading-tight">{project.title}</p>
            : <Skeleton className="mt-2 h-5 w-44" />}
        </div>
        {/* Mobile: collapsible stage menu. Desktop: always visible. */}
        <div className="px-4 pb-3 lg:hidden">
          <button type="button" aria-expanded={menuOpen} aria-controls="stage-nav" onClick={() => setMenuOpen((o) => !o)}
            className="flex h-11 w-full items-center justify-between rounded-md border border-line-strong px-3 text-sm">
            <span><span className="text-ink-faint">Step:</span> <span className="font-medium">{currentLabel}</span></span>
            <ChevronDown aria-hidden size={16} className={clsx('transition-transform duration-200', menuOpen && 'rotate-180')} />
          </button>
        </div>
        <nav id="stage-nav" aria-label="Research steps"
          className={clsx('px-2 pb-4 lg:block', menuOpen ? 'block' : 'hidden')}>
          <p className="eyebrow hidden px-2.5 pb-1.5 lg:block">Research steps</p>
          {nav}
        </nav>
      </aside>
      <main id="main" className="min-w-0 flex-1 px-4 py-6 lg:px-8 lg:py-8">
        {status === 'loading' ? <PageSkeleton /> : <div key={pathname} className="page-enter"><Outlet /></div>}
      </main>
    </div>
  )
}

function PageSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading project" className="max-w-4xl space-y-4">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <div className="grid gap-3 pt-4 sm:grid-cols-3">
        <Skeleton className="h-24" /><Skeleton className="h-24" /><Skeleton className="h-24" />
      </div>
      <Skeleton className="h-64" />
    </div>
  )
}
