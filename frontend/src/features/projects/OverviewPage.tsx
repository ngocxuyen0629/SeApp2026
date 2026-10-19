import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowRight, Bot, Search, User, Settings2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useBundle } from '@/store/project'
import { GAP_STATUS, STAGES, formatDateTime } from '@/lib/labels'
import type { HistoryEvent, StageState } from '@/types'
import { Card, PageHeader } from '@/components/ui'
import { StageStatusBadge } from '@/components/badges'

const ACTOR: Record<HistoryEvent['actor'], { icon: LucideIcon; label: string }> = {
  user: { icon: User, label: 'You' },
  ai: { icon: Bot, label: 'AI' },
  system: { icon: Settings2, label: 'System' },
}

/** What the researcher should look at next: anything waiting on them beats work in progress. */
function nextStep(stages: StageState[]) {
  return stages.find((s) => s.status === 'needs_review') ?? stages.find((s) => s.status === 'in_progress')
    ?? stages.find((s) => s.status === 'not_started')
}

export function OverviewPage() {
  const b = useBundle()
  const p = b.project
  const selected = b.papers.filter((x) => x.selection === 'selected')
  const analysed = b.analyses.length
  const unread = selected.filter((x) => x.readStatus !== 'read').length
  const next = nextStep(p.stages)
  const nextStage = next && STAGES.find((s) => s.id === next.id)!

  return (
    <div className="max-w-5xl">
      <PageHeader eyebrow={p.domain} title={p.title}>
        Started from: <q className="italic">{p.originalIdea}</q>
      </PageHeader>

      {nextStage && next && (
        <section aria-label="Suggested next step" className="mb-6 flex flex-col gap-3 rounded-lg border border-brand/30 bg-brand-soft p-5 sm:flex-row sm:items-center">
          <div className="flex-1">
            <p className="eyebrow text-brand">Suggested next step</p>
            <p className="mt-1 font-display text-lg">{nextStage.label}: {nextStage.hint.toLowerCase()}</p>
            <div className="mt-1.5"><StageStatusBadge status={next.status} /></div>
          </div>
          <Link to={nextStage.path} className="inline-flex h-10 items-center gap-1.5 self-start rounded-md bg-brand px-4 text-sm font-medium text-white no-underline hover:bg-brand-hover sm:self-auto">
            Open {nextStage.label} <ArrowRight aria-hidden size={16} />
          </Link>
        </section>
      )}

      <section aria-labelledby="stats" className="mb-8">
        <h2 id="stats" className="sr-only">Project at a glance</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Papers selected" value={selected.length} to="papers"
            detail={`${b.papers.length - selected.length} candidates or excluded`} />
          <Stat label="Papers analysed" value={analysed} to="matrix"
            detail={`${unread} not finished reading`} />
          <Stat label="Research gaps" value={b.gaps.length} to="gaps"
            detail={b.gaps.length ? `${b.gaps.filter((g) => g.status === 'evidence_supported').length} ${GAP_STATUS.evidence_supported.label.toLowerCase()}` : 'None yet'} />
          <Stat label="Directions" value={b.directions.length} to="directions"
            detail={`${b.directions.filter((d) => d.selection === 'selected').length} chosen`} />
        </div>
      </section>

      <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
        <section aria-labelledby="activity">
          <h2 id="activity" className="mb-3">Recent activity</h2>
          {b.history.length === 0 ? (
            <p className="text-sm text-ink-soft">Nothing has happened in this project yet.</p>
          ) : (
            <ol className="relative space-y-4 border-l border-line pl-5">
              {b.history.map((h) => {
                const a = ACTOR[h.actor]
                return (
                  <li key={h.id} className="relative">
                    <span className="absolute -left-[1.94rem] flex size-6 items-center justify-center rounded-full border border-line bg-surface">
                      <a.icon aria-hidden size={13} className="text-ink-soft" />
                    </span>
                    <p className="text-sm font-medium">{h.title}</p>
                    {h.detail && <p className="text-sm text-ink-soft">{h.detail}</p>}
                    <p className="mt-0.5 text-xs text-ink-faint">
                      {a.label} · {STAGES.find((s) => s.id === h.stage)!.label} · <time dateTime={h.at}>{formatDateTime(h.at)}</time>
                    </p>
                  </li>
                )
              })}
            </ol>
          )}
        </section>

        <aside aria-labelledby="scope">
          <h2 id="scope" className="mb-3">Search scope</h2>
          <Card className="p-4 text-sm">
            {b.searchScope.queries.length === 0 ? (
              <p className="text-ink-soft">No literature search has run yet.</p>
            ) : (
              <>
                <p className="flex items-center gap-1.5 text-ink-soft">
                  <Search aria-hidden size={14} />
                  <span><span className="tabular font-semibold text-ink">{b.searchScope.totalRetrieved}</span> results from {b.searchScope.sources.join(', ')}</span>
                </p>
                <ul className="mt-3 space-y-1.5">
                  {b.searchScope.queries.map((q) => (
                    <li key={q} className="rounded-sm bg-sunken px-2 py-1 font-mono text-xs">{q}</li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-ink-faint">
                  Gaps are only as complete as this search. Sources not listed here were not checked.
                </p>
              </>
            )}
          </Card>
        </aside>
      </div>
    </div>
  )
}

function Stat({ label, value, detail, to }: { label: string; value: number; detail: string; to: string }) {
  return (
    <Link to={to} className={clsx('lift group block rounded-lg border border-line bg-surface p-4 text-ink no-underline')}>
      <p className="text-sm text-ink-soft">{label}</p>
      <p className="tabular mt-1 font-display text-3xl">{value}</p>
      <p className="mt-1 flex items-center justify-between text-xs text-ink-faint">
        {detail}
        <ArrowRight aria-hidden size={14} className="transition-transform duration-200 group-hover:translate-x-0.5" />
      </p>
    </Link>
  )
}
