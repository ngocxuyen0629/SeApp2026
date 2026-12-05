import { useMemo } from 'react'
import clsx from 'clsx'
import { AlertCircle, ArrowRight, Bot, ClipboardList, Cog, Compass, FileText, History, Lightbulb, Package, Quote, Table2, User } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { useProject } from '@/store/project'
import { StageStepper } from '@/components/StageStepper'
import { formatDateTime } from '@/lib/labels'
import { JOURNEY, stageLabel, stepNotes, stepNumber } from '@/lib/progress'
import { readiness } from '@/lib/outline'
import type { HistoryEvent, ProjectBundle, StageId } from '@/types'
import { DOCK_LABELS } from './WorkspaceDock'
import { STAGE_TAB } from './dockLayout'
import { STEP_HINT } from './JourneyBar'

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
  if (suggested) items.push({ id: 'profile', text: `${plural(suggested, 'profile detail')} suggested by the AI — check ${suggested === 1 ? 'it' : 'them'}`, tab: 'profile' })
  const unvalidated = b.gaps.filter((g) => g.status === 'candidate' || g.status === 'needs_verification').length
  if (unvalidated) items.push({ id: 'gaps', text: `${plural(unvalidated, 'gap')} not validated yet`, tab: 'gaps' })
  const unchecked = b.evidence.filter((e) => e.verification === 'unchecked' || e.verification === 'needs_review').length
  if (unchecked) items.push({ id: 'evidence', text: `${plural(unchecked, 'quote')} not checked by you yet`, tab: 'evidence' })
  const proposed = b.directions.filter((d) => d.selection === 'proposed').length
  if (proposed && !b.directions.some((d) => d.selection === 'selected')) items.push({ id: 'directions', text: `${plural(proposed, 'direction')} proposed — none chosen yet`, tab: 'directions' })
  return items
}

/** The project at a glance: where it stands, what to do next, what needs the user, and how ready it is to write up. */
export function OverviewPanel({ onNavigate }: { onNavigate: (tab: ResultsTab) => void }) {
  const { bundle } = useProject()
  const ready = useMemo(() => (bundle ? readiness(bundle) : null), [bundle])
  if (!bundle || !ready) return null
  const { project, journey } = bundle

  const steps = JOURNEY.map((id) => journey?.steps.find((s) => s.id === id) ?? project.stages.find((s) => s.id === id) ?? { id, status: 'not_started' as const })
  const finished = steps.every((s) => s.status === 'completed')
  const currentId: StageId = (journey?.current ?? project.currentStage) === 'idea' ? 'clarify' : (journey?.current ?? project.currentStage)
  const nextTab = finished ? 'directions' : STAGE_TAB[currentId] ?? 'profile'
  const notes = stepNotes(project)
  const attention = attentionOf(bundle)
  const recent = [...bundle.history].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5)
  const chosen = bundle.directions.find((d) => d.selection === 'selected')

  const confirmed = bundle.profile.filter((f) => f.status === 'confirmed').length
  const filled = bundle.profile.filter((f) => f.value).length
  const included = bundle.papers.filter((p) => p.selection === 'selected').length
  const supported = bundle.gaps.filter((g) => g.status === 'evidence_supported').length
  const refuted = bundle.gaps.filter((g) => g.status === 'refuted').length
  const counts: { tab: ResultsTab; icon: LucideIcon; value: string; detail: string }[] = [
    { tab: 'profile', icon: ClipboardList, value: `${filled}/${bundle.profile.length}`, detail: `details filled, ${confirmed} confirmed` },
    { tab: 'papers', icon: FileText, value: String(included), detail: `included of ${plural(bundle.papers.length, 'paper')}` },
    { tab: 'matrix', icon: Table2, value: String(bundle.analyses.length), detail: bundle.analyses.length === 1 ? 'paper compared' : 'papers compared' },
    { tab: 'gaps', icon: Lightbulb, value: String(bundle.gaps.length), detail: `${supported} supported, ${refuted} not supported` },
    { tab: 'directions', icon: Compass, value: String(bundle.directions.length), detail: chosen ? 'one chosen' : 'none chosen yet' },
    { tab: 'evidence', icon: Quote, value: String(bundle.evidence.length), detail: bundle.evidence.length === 1 ? 'quote collected' : 'quotes collected' },
  ]

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 pb-6">
      <h2 className="sr-only">Overview</h2>

      <section aria-label="Where the project stands" className={clsx(card, 'p-5')}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-80">
            <p className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint">
              {finished ? 'All six steps done' : `Step ${stepNumber(currentId)} of ${JOURNEY.length} · ${stageLabel(currentId)}`}
            </p>
            {project.originalIdea && <p className="mt-2 line-clamp-3 text-sm text-ink-soft">{project.originalIdea}</p>}
            <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-faint">
              {project.domain && <span className="rounded-md bg-sunken px-2 py-px text-ink-soft">{project.domain}</span>}
              <span>Updated {formatDateTime(project.updatedAt)}</span>
            </p>
            <p className="mt-3 text-sm text-ink">{finished ? 'All research steps are complete.' : STEP_HINT[currentId]}</p>
          </div>
          <button type="button" onClick={() => onNavigate(nextTab)}
            className="btn-aurora inline-flex h-11 shrink-0 items-center gap-2 rounded-lg px-5 text-sm font-semibold">
            {finished ? 'Review directions' : `Continue: ${DOCK_LABELS[nextTab]}`} <ArrowRight aria-hidden size={16} />
          </button>
        </div>
        <div className="mt-5 overflow-x-auto pb-1">
          <div className="min-w-[32rem]">
            <StageStepper tone="light" label="Research journey" currentId={finished ? undefined : currentId}
              items={steps.map((s) => ({ id: s.id, label: stageLabel(s.id), status: s.status, note: notes[s.id] }))}
              onSelect={(id) => onNavigate(STAGE_TAB[id] ?? 'profile')} />
          </div>
        </div>
      </section>

      <section aria-label="Step by step" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {counts.map((c) => (
          <button key={c.tab} type="button" onClick={() => onNavigate(c.tab)} aria-label={`${DOCK_LABELS[c.tab]}: ${c.value} ${c.detail}`}
            className={clsx(card, 'min-w-0 p-4 text-left transition-colors hover:border-brand/50 hover:bg-brand-soft')}>
            <span className="flex items-center gap-1.5 text-xs font-medium text-ink-soft"><c.icon aria-hidden size={14} className="text-brand" />{DOCK_LABELS[c.tab]}</span>
            <span className="mt-2 block font-display text-3xl leading-none text-ink">{c.value}</span>
            <span className="mt-1 block text-xs text-ink-soft">{c.detail}</span>
          </button>
        ))}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section aria-labelledby="overview-attention" className={clsx(card, 'p-5')}>
          <h3 id="overview-attention" className="flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink">
            <AlertCircle aria-hidden size={16} className="text-brand" /> Needs your attention
          </h3>
          {attention.length === 0
            ? <p className="mt-3 text-sm text-ink-soft">Nothing is waiting on you right now.</p>
            : <ul className="mt-3 space-y-2">
              {attention.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => onNavigate(a.tab)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3 py-2.5 text-left text-sm text-ink transition-colors hover:border-brand/50 hover:bg-brand-soft">
                    <span className="min-w-0">{a.text}</span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand">Open {DOCK_LABELS[a.tab]} <ArrowRight aria-hidden size={13} /></span>
                  </button>
                </li>
              ))}
            </ul>}
        </section>

        <section aria-labelledby="overview-ready" className={clsx(card, 'p-5')}>
          <h3 id="overview-ready" className="flex items-center justify-between gap-2 font-sans text-base font-semibold tracking-normal text-ink">
            <span className="flex items-center gap-2"><Package aria-hidden size={16} className="text-brand" /> Ready to write up</span>
            <span className="tabular text-brand">{ready.score}%</span>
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
          <p className="mt-3 text-xs text-ink-faint">“Write an outline” appears at the top right once the project has a paper to cite.</p>
        </section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {chosen && (
          <section aria-labelledby="overview-direction" className={clsx(card, 'p-5')}>
            <h3 id="overview-direction" className="flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink">
              <Compass aria-hidden size={16} className="text-brand" /> Chosen direction
            </h3>
            <p className="mt-3 font-medium text-ink">{chosen.title}</p>
            {chosen.researchQuestion && <p className="mt-2 text-sm text-ink-soft"><span className="font-medium text-ink">Research question: </span>{chosen.researchQuestion}</p>}
            {chosen.method && <p className="mt-1 text-sm text-ink-soft"><span className="font-medium text-ink">Method: </span>{chosen.method}</p>}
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
            ? <p className="mt-3 text-sm text-ink-soft">Nothing recorded yet.</p>
            : <ol className="mt-3 space-y-2">
              {recent.map((e) => {
                const a = ACTOR[e.actor]
                return (
                  <li key={e.id} className="flex items-start gap-3 text-sm">
                    <a.icon aria-hidden size={14} className="mt-0.5 shrink-0 text-ink-faint" />
                    <span className="min-w-0 flex-1 text-ink">{e.title}</span>
                    <time dateTime={e.at} className="tabular shrink-0 text-xs text-ink-faint">{formatDateTime(e.at)}</time>
                  </li>
                )
              })}
            </ol>}
          <button type="button" onClick={() => onNavigate('activity')} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand">
            View all in Activity <ArrowRight aria-hidden size={14} />
          </button>
        </section>
      </div>
    </div>
  )
}
