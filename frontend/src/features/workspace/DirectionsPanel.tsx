import clsx from 'clsx'
import { Fragment, useEffect, useRef, useState, type Ref } from 'react'
import { ArrowRight, Check, ChevronRight, Compass, Layers, Target } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { GAP_STATUS } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { Direction, Gap } from '@/types'
import { AnimatedCollapse, CARD, H3, Stat, StatRow, StepProgress, stagger } from './shared'
import { AiAssessment } from './AiAssessment'
import { AgentText } from './AgentText'
import { EvidenceCitation } from './EvidenceCitation'
import { M6Report } from './M6Report'
import { GAP_EVIDENCE_RELATION, useGapSources } from './useGapSources'
import { BrandBackdrop } from './BrandPattern'

/**
 * The last step of the journey. Directions are not generated here: gap discovery drafts some and validating a gap
 * proposes more, so an empty list points back to Gaps.
 */
export function DirectionsPanel({ compact = false, onNavigate }: { compact?: boolean; onNavigate?: (tab: ResultsTab) => void }) {
  const { bundle, setDirection, refresh } = useProject()
  const b = bundle!
  const list = b.directions
  const chosen = list.filter((d) => d.selection === 'selected').length
  const gaps = new Map(b.gaps.map((g) => [g.id, g]))
  const [picked, setPicked] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [failedChoice, setFailedChoice] = useState<string | null>(null)
  const detail = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!compact || !picked) return
    detail.current?.focus({ preventScroll: true })
    detail.current?.scrollIntoView?.({ block: 'nearest' })
  }, [compact, picked])

  const updateSelection = async (direction: Direction, selection: Direction['selection']) => {
    setSaving(direction.id)
    setFailedChoice(null)
    try {
      await setDirection(direction.id, selection)
    } catch {
      setFailedChoice(direction.id)
    } finally {
      setSaving(null)
    }
  }
  const renderDetail = (direction: Direction) => (
    <DirectionDetail direction={direction} gap={gaps.get(direction.gapId)}
      detailRef={compact && picked === direction.id ? detail : undefined} busy={saving !== null}
      saving={saving === direction.id} failed={failedChoice === direction.id}
      onChange={(selection) => void updateSelection(direction, selection)} />
  )
  return (
    <>
      {b.loadErrors?.verification && <p role="alert" className="mb-3 rounded-xl bg-bad-bg p-3 text-sm text-bad">
        Saved source checks could not be loaded. These are basic direction details.{' '}
        <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading source checks</button>
      </p>}
      {!compact && <><header className="tab-hero mb-4">
        <h2 className="font-sans text-xl font-semibold tracking-normal text-ink">Directions</h2>
      </header>
      <StatRow>
        <Stat icon={Compass} label="Directions" value={list.length} tone="brand" />
        <Stat icon={Target} label="Chosen" value={chosen} tone={chosen ? 'ok' : 'neutral'} />
        <Stat icon={Layers} label="Gaps covered" value={new Set(list.map((d) => d.gapId)).size} />
      </StatRow></>}
      {compact && <>
        <header className={clsx('relative isolate bg-brand px-4 py-3', list.length > 0 ? 'rounded-t-xl' : 'mb-4 rounded-xl')}>
          <BrandBackdrop variant="directions" />
          <h2 className="font-sans text-lg font-semibold tracking-normal text-white">Directions</h2>
        </header>
        {list.length > 0 && <div role="region" aria-label="Research directions table" data-dock-focus tabIndex={0}
          className="overflow-x-auto rounded-b-xl border border-line bg-surface focus-visible:outline-2 focus-visible:outline-brand">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Proposed research directions</caption>
            <thead className="sr-only"><tr><th scope="col">Direction</th></tr></thead>
            <tbody>{list.map((d) => {
              const open = picked === d.id
              const gap = gaps.get(d.gapId)
              return <Fragment key={d.id}>
                 <tr className={clsx('border-t border-line motion-safe:transition-colors', open && 'bg-brand-soft')}>
                  <th scope="row" className="px-4 py-1">
                    <button type="button" aria-expanded={open}
                      aria-label={`${open ? 'Hide details' : 'View details'}: ${d.title}`}
                      onClick={() => setPicked(open ? null : d.id)}
                       className={clsx('group flex min-h-11 w-full items-start gap-1.5 rounded-sm py-2.5 text-left leading-snug motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-brand',
                        open ? 'text-brand' : 'text-ink hover:text-brand')}>
                       <ChevronRight aria-hidden size={14} className={clsx('mt-0.5 shrink-0 motion-safe:transition-transform', open ? 'rotate-90' : 'text-ink-soft')} />
                      <span className={clsx('min-w-0 font-medium [overflow-wrap:anywhere]', d.selection === 'dismissed' ? 'line-through' : 'group-hover:underline group-hover:underline-offset-2')}>{d.title}</span>
                    </button>
                    <div className="-mt-1 mb-2 ml-5 space-y-1 text-xs font-normal text-ink-soft [overflow-wrap:anywhere]">
                      {gap && <p className="text-sm font-medium text-brand">From gap: {gap.title}</p>}
                      {d.selection === 'selected' && !open && <p className="font-medium text-ok">Chosen</p>}
                      {d.selection === 'dismissed' && <p>Dismissed</p>}
                      {d.unverifiedDraft ? <p>{GAP_STATUS[gap?.status ?? 'needs_verification'].label}</p>
                        : d.source === 'verification' && <p>From source check</p>}
                    </div>
                  </th>
                </tr>
                <tr><td className="p-0">
                  <AnimatedCollapse open={open}>{renderDetail(d)}</AnimatedCollapse>
                </td></tr>
              </Fragment>
            })}</tbody>
          </table>
        </div>}
      </>}
      {list.length === 0 && !b.loadErrors?.verification && <div className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-soft">
        <p>{b.gaps.length
          ? 'Validate a gap to get directions.'
          : 'Find and validate a gap first.'}</p>
        {onNavigate && <button type="button" onClick={() => onNavigate('gaps')}
          className="btn-aurora mt-3 inline-flex min-h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold">
          Go to Gaps <ArrowRight aria-hidden size={15} />
        </button>}
      </div>}
      {!compact && list.length > 0 && <ul className="space-y-3">
        {list.map((d, i) => <li key={d.id} style={stagger(i)} className={clsx(CARD, '!p-0 !rounded-xl', d.selection === 'selected' && '!border-brand')}>
          {renderDetail(d)}
        </li>)}
      </ul>}
    </>
  )
}

function DirectionDetail({ direction: d, gap, detailRef, busy, saving, failed, onChange }: {
  direction: Direction; gap?: Gap; detailRef?: Ref<HTMLElement>; busy: boolean; saving: boolean
  failed: boolean; onChange: (selection: Direction['selection']) => void
}) {
  const chosen = d.selection === 'selected'
  const dismissed = d.selection === 'dismissed'
  const hasFurtherDetails = d.rationale || d.contribution || d.resources?.length || d.uncertainties.length
  const sources = useGapSources(gap)
  const withSources = (text: string) => sources.citedText(text, d.citationAnchors ?? [])

  return <section ref={detailRef} tabIndex={detailRef ? -1 : undefined} aria-label={`Details: ${d.title}`}
     className="workspace-reveal min-w-0 p-4 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand sm:p-6">
    <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
      <div className="min-w-0 flex-1 basis-72">
        {!detailRef && <>
          {chosen && <p className="mb-2 text-xs font-medium text-ok">Your direction</p>}
          {dismissed && <p className="mb-2 text-xs font-medium text-ink-soft">Dismissed</p>}
          <h3 className={clsx(H3, dismissed && 'line-through')}>{d.title}</h3>
          {gap && <p className="mt-1 text-sm font-medium text-brand">From gap: {gap.title}</p>}
          {d.unverifiedDraft && <p className="mt-1 text-xs text-ink-soft">{GAP_STATUS[gap?.status ?? 'needs_verification'].label}</p>}
        </>}
        {d.researchQuestion && <div className={clsx('max-w-prose', !detailRef && 'mt-4')}>
          <h4 className="mb-1 text-sm font-semibold text-ink">Research question</h4>
          <div className="text-base leading-relaxed text-ink"><AgentText text={d.researchQuestion} /></div>
        </div>}
      </div>
      <div>
        {!dismissed && <button type="button" onClick={() => onChange(chosen ? 'proposed' : 'selected')} aria-pressed={chosen} disabled={busy}
          className={clsx('inline-flex min-h-11 items-center gap-1 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-50',
            chosen ? 'btn-aurora' : 'border border-line-strong bg-surface text-ink hover:border-brand hover:text-brand')}>
          {chosen && <Check aria-hidden size={14} strokeWidth={3} />}
          {saving ? 'Saving…' : chosen ? 'Chosen' : 'Choose this'}
        </button>}
        <button type="button" disabled={busy} onClick={() => onChange(dismissed ? 'proposed' : 'dismissed')}
          className="min-h-11 rounded-full px-4 text-sm font-semibold text-ink-soft hover:text-brand disabled:opacity-50">
          {dismissed ? 'Restore' : 'Dismiss'}
        </button>
        {saving && <StepProgress label="Direction selection progress" steps={['Saving your direction…']} running className="mt-2 text-sm" />}
        {failed && <p role="alert" className="mt-2 text-sm text-bad">Could not save your choice. Try again.</p>}
      </div>
    </header>
    {d.method && <div className="mt-5 max-w-prose text-sm leading-relaxed text-ink-soft">
      <h4 className="mb-1 font-semibold text-ink">Proposed method</h4>
      {withSources(d.method)}
    </div>}
    {gap && <DirectionGapSources gap={gap} {...sources} />}
    {!!hasFurtherDetails && <details className="mt-5 rounded-xl border border-line text-sm leading-relaxed">
      <summary className="cursor-pointer rounded-xl px-4 py-3 font-semibold text-ink hover:bg-sunken focus-visible:outline-2 focus-visible:outline-brand">Research details and limitations</summary>
      <div className="max-w-prose space-y-3 px-4 pb-4 text-ink-soft">
        {d.rationale && <div><h4 className="font-semibold text-ink">Why this direction</h4>{withSources(d.rationale)}</div>}
        {!!d.resources?.length && <div><h4 className="font-semibold text-ink">Resources</h4><ul className="list-disc pl-5">{d.resources.map((resource, index) => <li key={index}>{withSources(resource)}</li>)}</ul></div>}
        {d.contribution && <div><h4 className="font-semibold text-ink">Expected contribution</h4>{withSources(d.contribution)}</div>}
        {d.uncertainties.length > 0 && <div><h4 className="font-semibold text-ink">Still uncertain</h4><ul className="list-disc pl-5">{d.uncertainties.map((uncertainty, index) => <li key={index}>{withSources(uncertainty)}</li>)}</ul></div>}
      </div>
    </details>}
    {d.assessed === false
      ? <p className="mt-3 text-xs text-ink-soft">No AI assessment available.</p>
      : <AiAssessment scores={d} />}
  </section>
}

function DirectionGapSources({ gap, linkedEvidence, citedText }: { gap: Gap } & ReturnType<typeof useGapSources>) {
  const compared = linkedEvidence.filter(({ reference }) => reference?.quote?.trim())
  const checked = gap.verification
  if (!compared.length && !checked?.papers.length) return null

  return <details className="mt-5 rounded-xl border border-line text-sm">
    <summary className="cursor-pointer rounded-xl px-4 py-3 font-semibold text-ink hover:bg-sunken focus-visible:outline-2 focus-visible:outline-brand">Evidence for the source gap</summary>
    <div className="space-y-3 px-4 pb-4 text-ink-soft">
      {gap.reasoning && <div className="max-w-prose">{citedText(gap.reasoning, checked ? 'validation' : 'discovery')}</div>}
      {!!checked?.papers.length && <M6Report report={checked} />}
      {compared.length > 0 && <div>
        <h4 className="font-semibold text-ink">Compared-paper excerpts</h4>
        <ul className="mt-2 space-y-2">{compared.map(({ link, reference }) => reference && (
          <li key={`${link.evidenceId}:${link.relation}`} className="flex items-baseline gap-2">
            <EvidenceCitation reference={reference} />
            <div className="min-w-0">
              <AgentText text={link.explanation || reference.title} />
              <p className="text-xs">{GAP_EVIDENCE_RELATION[link.relation]}</p>
            </div>
          </li>
        ))}</ul>
      </div>}
    </div>
  </details>
}
