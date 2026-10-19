import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowRight } from 'lucide-react'
import { listProjects } from '@/api/client'
import type { ProjectSummary } from '@/types'
import { STAGES, STAGE_STATUS, formatDate } from '@/lib/labels'
import { PageHeader, Skeleton } from '@/components/ui'
import { useAuth } from '@/store/auth'
import { StageStatusBadge } from '@/components/badges'

export function ProjectsPage() {
  const { user } = useAuth()
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  useEffect(() => { listProjects().then(setProjects) }, [])

  return (
    <main id="main" className="mx-auto w-full max-w-5xl px-4 py-8 lg:py-10">
      <PageHeader eyebrow="Your workspace" title="Research projects">
        {user && <>Welcome back, {user.name}. </>}
        Each project follows one idea from a rough question to evidence-backed research directions.
      </PageHeader>
      <ul className="stagger grid gap-4 md:grid-cols-2" aria-busy={!projects}>
        {!projects && [0, 1].map((i) => <li key={i}><Skeleton className="h-48 rounded-lg" /></li>)}
        {projects?.map((p) => <ProjectCard key={p.id} p={p} />)}
      </ul>
    </main>
  )
}

function ProjectCard({ p }: { p: ProjectSummary }) {
  const stage = STAGES.find((s) => s.id === p.currentStage)!
  const stageStatus = p.stages.find((s) => s.id === p.currentStage)!.status
  const done = p.stages.filter((s) => s.status === 'completed').length
  return (
    <li className="group relative flex flex-col rounded-lg border border-line bg-surface p-5 lift focus-within:shadow-pop">
      <h2 className="text-lg">
        {/* Whole card is clickable via the stretched link; only one tab stop per card. */}
        <Link to={`/projects/${p.id}`} className="text-ink no-underline after:absolute after:inset-0 after:rounded-lg">
          {p.title}
        </Link>
      </h2>
      <p className="mt-1 line-clamp-2 text-sm text-ink-soft">“{p.originalIdea}”</p>

      <div className="mt-4" aria-label={`${done} of ${p.stages.length} steps done`}>
        <div className="flex gap-1" aria-hidden>
          {p.stages.map((s) => (
            <span key={s.id} title={`${STAGES.find((x) => x.id === s.id)!.label}: ${STAGE_STATUS[s.status].label}`}
              className={clsx('h-1.5 flex-1 rounded-full', {
                'bg-ok': s.status === 'completed', 'bg-warn': s.status === 'needs_review',
                'bg-info': s.status === 'in_progress', 'bg-line': s.status === 'not_started',
              })} />
          ))}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-ink-soft">Now at <span className="font-medium text-ink">{stage.label}</span></span>
        <StageStatusBadge status={stageStatus} />
      </div>

      <dl className="mt-4 flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-3 text-xs text-ink-soft">
        <div><dt className="inline">Papers </dt><dd className="tabular inline font-semibold text-ink">{p.paperCount}</dd></div>
        <div><dt className="inline">Gaps </dt><dd className="tabular inline font-semibold text-ink">{p.gapCount}</dd></div>
        <div><dt className="inline">Updated </dt><dd className="inline">{formatDate(p.updatedAt)}</dd></div>
        <ArrowRight aria-hidden size={16} className="ml-auto text-ink-faint transition-transform duration-200 group-hover:translate-x-0.5" />
      </dl>
    </li>
  )
}
