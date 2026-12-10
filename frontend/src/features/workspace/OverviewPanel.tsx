import { useMemo, useState } from 'react'
import clsx from 'clsx'
import { AlertCircle, ArrowRight, Bot, ClipboardList, Cog, Compass, FileText, History, Lightbulb, Package, Table2, User } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { listProjectHistory, type ResultsTab } from '@/api/client'
import { useProject } from '@/store/project'
import { StageStepper } from '@/components/StageStepper'
import { formatDateTime } from '@/lib/labels'
import { JOURNEY, stageLabel } from '@/lib/progress'
import { readiness } from '@/lib/outline'
import type { HistoryEvent, ProjectBundle, StageId } from '@/types'
import { DOCK_LABELS } from './WorkspaceDock'
import { STAGE_TAB } from './dockLayout'
import { BrandBackdrop } from './BrandPattern'

const card = 'rounded-xl border border-line bg-surface'
const ACTOR: Record<HistoryEvent['actor'], { label: string; icon: LucideIcon }> = {
  user: { label: 'You', icon: User }, ai: { label: 'AI', icon: Bot }, system: { label: 'System', icon: Cog },
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

interface Attention { id: string; text: string; tab: ResultsTab }

/** What is waiting on the user, each pointing at the view where it is handled. Read from the project; nothing is estimated. */
function attentionOf(b: ProjectBundle): Attention[] {
  const items: Attention[] = []
  const suggested = b.profile.filter((f) => !f.notApplicable && (f.status === 'inferred' || f.status === 'tentative')).length
  if (suggested) items.push({ id: 'profile', text: `Review ${plural(suggested, 'AI-suggested detail')}`, tab: 'profile' })
  const unvalidated = b.gaps.filter((g) => g.status === 'candidate' || g.status === 'needs_verification').length
  if (unvalidated) items.push({ id: 'gaps', text: `Validate ${plural(unvalidated, 'gap')}`, tab: 'gaps' })
  const proposed = b.directions.some((d) => d.selection === 'proposed')
  if (proposed && !b.directions.some((d) => d.selection === 'selected')) items.push({ id: 'directions', text: 'Choose a direction', tab: 'directions' })
  return items
}

/** The project at a glance: where it stands, what to do next, what needs the user, and how ready it is to write up. */
export function OverviewPanel({ onNavigate }: { onNavigate: (tab: ResultsTab) => void }) {
  const { bundle } = useProject()
  const ready = useMemo(() => (bundle ? readiness(bundle) : null), [bundle])
  const [showAll, setShowAll] = useState(false)
  const [allHistory, setAllHistory] = useState<HistoryEvent[] | null>(null)
  const [historyError, setHistoryError] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  if (!bundle || !ready) return null
  const { project, journey } = bundle

  const steps = JOURNEY.map((id) => journey?.steps.find((s) => s.id === id) ?? project.stages.find((s) => s.id === id) ?? { id, status: 'not_started' as const })
  const finished = steps.every((s) => s.status === 'completed')
  const currentId: StageId = (journey?.current ?? project.currentStage) === 'idea' ? 'clarify' : (journey?.current ?? project.currentStage)
  const nextTab = finished ? 'directions' : STAGE_TAB[currentId] ?? 'profile'
  const attention = attentionOf(bundle)
  const recent = [...(allHistory ?? bundle.history)].sort((a, b) => b.at.localeCompare(a.at))
  const chosen = bundle.directions.find((d) => d.selection === 'selected')
  const counts: { tab: ResultsTab; icon: LucideIcon; value: string; description: string }[] = [
    { tab: 'profile', icon: ClipboardList, value: `${bundle.profile.filter((f) => f.value).length}/${bundle.profile.length}`, description: 'details filled' },
    { tab: 'papers', icon: FileText, value: String(bundle.papers.filter((p) => p.selection === 'selected').length), description: 'papers included' },
    { tab: 'matrix', icon: Table2, value: String(bundle.analyses.length), description: 'papers compared' },
    { tab: 'gaps', icon: Lightbulb, value: String(bundle.gaps.length), description: 'gaps' },
    { tab: 'directions', icon: Compass, value: String(bundle.directions.length), description: 'directions' },
  ]

  const toggleHistory = async () => {
    if (showAll) { setShowAll(false); return }
    setHistoryError(false)
    setHistoryLoading(true)
    try {
      setAllHistory(await listProjectHistory(project.id))
      setShowAll(true)
    } catch {
      setHistoryError(true)
    } finally {
      setHistoryLoading(false)
    }
  }
  const historyItem = (e: HistoryEvent) => {
    const a = ACTOR[e.actor]
    return (
      <li key={e.id} className="flex items-start gap-3 text-sm">
        <a.icon aria-hidden size={14} className="mt-0.5 shrink-0 text-ink-faint" />
        <span className="min-w-0 flex-1 text-ink">{e.title}</span>
        <time dateTime={e.at} className="tabular shrink-0 text-xs text-ink-faint">{formatDateTime(e.at)}</time>
      </li>
    )
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 pb-6">
      <h2 className="sr-only">Overview</h2>

      <section aria-labelledby="overview-journey" className={clsx(card, 'overflow-hidden')}>
        <div className="relative isolate flex flex-wrap items-start justify-between gap-3 bg-brand p-5">
          <BrandBackdrop variant="journey" />
          <div className="min-w-0 flex-1 basis-48">
            <h3 id="overview-journey" className="font-sans text-lg font-semibold tracking-normal text-white">Research journey</h3>
            {project.originalIdea && <p className="mt-2 line-clamp-3 text-sm text-white">{project.originalIdea}</p>}
          </div>
          <button type="button" onClick={() => onNavigate(nextTab)}
            className="inline-flex h-11 shrink-0 items-center gap-2 rounded-lg bg-surface px-5 text-sm font-semibold text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
            {finished ? 'Review directions' : `Continue: ${DOCK_LABELS[nextTab]}`} <ArrowRight aria-hidden size={16} />
          </button>
        </div>
        {/* Padding (cancelled by the negative margin) gives the current step's pulse ring and the hover scale room, which overflow-x would otherwise clip. */}
        <div className="border-t border-line bg-canvas px-5 py-1">
          <div className="-mx-3 overflow-x-auto px-3 py-3">
            <div className="min-w-[32rem]">
              <StageStepper tone="light" label="Research journey" currentId={finished ? undefined : currentId}
                items={steps.map((s) => ({ id: s.id, label: stageLabel(s.id), status: s.status }))}
                onSelect={(id) => onNavigate(STAGE_TAB[id] ?? 'profile')} />
            </div>
          </div>
        </div>
      </section>

      <section aria-label="Project summary" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {counts.map((c) => (
          <button key={c.tab} type="button" onClick={() => onNavigate(c.tab)} aria-label={`${DOCK_LABELS[c.tab]}: ${c.value} ${c.description}`}
            className={clsx(card, 'min-w-0 p-4 text-left transition-colors hover:border-brand/50 hover:bg-brand-soft')}>
            <span className="flex items-center gap-1.5 text-xs font-medium text-ink-soft"><c.icon aria-hidden size={14} className="text-brand" />{DOCK_LABELS[c.tab]}</span>
            <span className="mt-2 block font-display text-3xl leading-none text-ink">{c.value}</span>
          </button>
        ))}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        {attention.length > 0 && (
          <section aria-labelledby="overview-attention" className={clsx(card, 'p-5')}>
            <h3 id="overview-attention" className="flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink">
              <AlertCircle aria-hidden size={16} className="text-brand" /> To review
            </h3>
            <ul className="mt-3 space-y-2">
              {attention.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => onNavigate(a.tab)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3 py-2.5 text-left text-sm text-ink transition-colors hover:border-brand/50 hover:bg-brand-soft">
                    <span className="min-w-0">{a.text}</span>
                    <ArrowRight aria-hidden size={14} className="shrink-0 text-brand" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="overview-ready" className={clsx(card, 'p-5', !attention.length && 'lg:col-span-2')}>
          <h3 id="overview-ready" className="flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink">
            <Package aria-hidden size={16} className="text-brand" /> Writing checklist
          </h3>
          <ul className="mt-3 space-y-3">
            {ready.items.map((i) => (
              <li key={i.label}>
                <p className="flex items-center justify-between gap-2 text-sm"><span className="text-ink">{i.label}</span><span className="text-xs text-ink-soft">{i.detail}</span></p>
                <span aria-hidden className="mt-1 block h-1.5 overflow-hidden rounded-full bg-sunken">
                  <span className="block h-full rounded-full bg-brand" style={{ width: `${i.percent}%` }} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {chosen && (
          <section aria-labelledby="overview-direction" className={clsx(card, 'p-5')}>
            <h3 id="overview-direction" className="flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink">
              <Compass aria-hidden size={16} className="text-brand" /> Chosen direction
            </h3>
            <p className="mt-3 font-medium text-ink">{chosen.title}</p>
            <button type="button" onClick={() => onNavigate('directions')} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand">
              Open Directions <ArrowRight aria-hidden size={14} />
            </button>
          </section>
        )}

        <section aria-labelledby="overview-recent" className={clsx(card, 'p-5', !chosen && 'lg:col-span-2')}>
          <h3 id="overview-recent" className="flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink">
            <History aria-hidden size={16} className="text-brand" /> Recent activity
          </h3>
          {recent.length === 0
            ? <p className="mt-3 text-sm text-ink-soft">No activity yet.</p>
            : <ol className="mt-3 space-y-2">{recent.slice(0, 5).map(historyItem)}</ol>}
          <div id="overview-activity" aria-hidden={!showAll} inert={!showAll}
            className={clsx('grid', showAll ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
              'motion-safe:transition-[grid-template-rows,opacity] motion-safe:duration-300 motion-safe:ease-out')}>
            <div className="min-h-0 overflow-hidden">
              <ol className="mt-2 space-y-2">{recent.slice(5).map(historyItem)}</ol>
            </div>
          </div>
          {historyError && <p role="alert" className="mt-3 text-sm text-bad">Could not load all activity. Try again.</p>}
          {bundle.history.length > 5 && <button type="button" onClick={() => void toggleHistory()} disabled={historyLoading}
            aria-expanded={showAll} aria-controls="overview-activity" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand disabled:opacity-50">
            {historyLoading ? 'Loading…' : showAll ? 'Show less' : 'View all activity'}
          </button>}
        </section>
      </div>
    </div>
  )
}
