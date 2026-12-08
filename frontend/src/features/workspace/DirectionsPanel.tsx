import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Compass, FileText, Gauge, Layers, Target } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { useProject } from '@/store/project'
import type { Direction } from '@/types'
import { CARD, H3, SECTION, Stat, StatRow, stagger } from './shared'
import { NextStep } from './GapsPanel'
import { OutlineModal } from './OutlineModal'

function Score({ label, value, i, rationale }: { label: string; value: number | null; i: number; rationale: string }) {
  return (
    <span className="block rounded-lg border border-line bg-canvas p-3">
      <span className="block" role="img" aria-label={`${label}: ${value === null ? 'Not assessed' : `${value} out of 5`}`}>
        <span aria-hidden className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-medium text-ink-soft">{label}</span>
          <span className="tabular font-display text-xl leading-none text-brand">{value ?? '—'}<span className="font-sans text-xs text-ink-faint"> / 5</span></span>
        </span>
        <span aria-hidden className="mt-2 block h-1.5 overflow-hidden rounded-full bg-line">
          <span className="pip-in block h-full rounded-full bg-brand" style={{ width: `${value === null ? 0 : (value / 5) * 100}%`, ...stagger(i) }} />
        </span>
      </span>
      {value === null && <span className="mt-1.5 block text-xs text-ink-faint">Not assessed{rationale ? ` — ${rationale}` : ''}</span>}
      {value !== null && rationale && <span className="mt-1.5 block text-xs text-ink-faint">{rationale}</span>}
    </span>
  )
}

/**
 * The last step of the journey. Directions are not generated here: gap discovery drafts some and validating a gap
 * proposes more, so an empty list points back to Gaps. The step ends with writing an outline for the chosen direction.
 */
export function DirectionsPanel({ compact = false, onNavigate }: { compact?: boolean; onNavigate?: (tab: ResultsTab) => void }) {
  const { bundle, setDirection, refresh } = useProject()
  const b = bundle!
  const list = b.directions
  const chosen = list.filter((d) => d.selection === 'selected').length
  const gapTitle = new Map(b.gaps.map((g) => [g.id, g.title]))
  const [picked, setPicked] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [failedChoice, setFailedChoice] = useState<string | null>(null)
  const [outline, setOutline] = useState(false)
  const detail = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!compact || !picked) return
    detail.current?.focus({ preventScroll: true })
    detail.current?.scrollIntoView?.({ block: 'start' })
  }, [compact, picked])

  const closeOutline = useCallback(() => setOutline(false), [])
  const choose = async (direction: Direction) => {
    setSaving(direction.id)
    setFailedChoice(null)
    try {
      await setDirection(direction.id, direction.selection === 'selected' ? 'proposed' : 'selected')
    } catch {
      setFailedChoice(direction.id)
    } finally {
      setSaving(null)
    }
  }
  return (
    <>
      {b.loadErrors?.verification && <p role="alert" className="mb-3 rounded-xl bg-bad-bg p-3 text-sm text-bad">
        Saved source checks could not be loaded. These are basic direction details.{' '}
        <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading source checks</button>
      </p>}
      {!compact && <><header className="tab-hero mb-4">
        <p className={SECTION}>Research direction formulation</p>
        <h2 className="mt-1 font-sans text-xl font-semibold tracking-normal text-ink">Directions &amp; research questions</h2>
        <p className="mt-1.5 text-sm text-ink-soft">Each direction came out of a gap, with the question it would answer and how it scores. The final decision is yours.</p>
      </header>
      <StatRow>
        <Stat icon={Compass} label="Directions" value={list.length} tone="brand" />
        <Stat icon={Target} label="Chosen" value={chosen} tone={chosen ? 'ok' : 'neutral'} hint="You pick one" />
        <Stat icon={Layers} label="Gaps covered" value={new Set(list.map((d) => d.gapId)).size} />
        <Stat icon={Gauge} label="Scored" value={list.filter((d) => d.assessed !== false).length} hint={list.some((d) => d.assessed !== false) ? 'Out of 5 each' : 'Not available yet'} />
      </StatRow></>}
      {compact && <>
        <header className="mb-3">
          <h2 className="font-sans text-lg font-semibold tracking-normal text-ink">Choose direction</h2>
          <p className="mt-0.5 text-sm text-ink-soft">Review research directions and drafts. Scores are shown where available.</p>
        </header>
        {list.length > 0 && <p className="mb-3 text-sm text-ink-soft">Open a direction to see its research question, assessment and selection controls.</p>}
        {list.length > 0 && <div role="region" aria-label="Research directions table" data-dock-focus tabIndex={0}
          className="mb-3 overflow-x-auto rounded-xl border border-line bg-surface focus-visible:outline-2 focus-visible:outline-brand">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Proposed research directions and their assessments. Scores are out of five.</caption>
            <thead className="bg-sunken text-xs text-ink-soft"><tr><th scope="col" className="p-3">Direction</th><th scope="col" className="p-3">Novelty / 5</th><th scope="col" className="p-3">Feasibility / 5</th><th scope="col" className="p-3">Impact / 5</th></tr></thead>
            <tbody>{list.map((d) => <tr key={d.id} className="border-t border-line align-top">
              <th scope="row" className="p-3 font-medium">
                <button type="button" aria-expanded={picked === d.id}
                  aria-label={`${picked === d.id ? 'Hide details' : 'View details'}: ${d.title}`}
                  onClick={() => setPicked(picked === d.id ? null : d.id)}
                  className="min-h-11 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-brand">
                  <span className="block text-ink">{d.title}</span>
                  {(d.unverifiedDraft || d.source === 'verification') && (
                    <span className="mt-1 block text-xs text-ink-soft">{d.unverifiedDraft ? 'Unverified draft — no papers found' : 'Proposed after validating the gap'}</span>
                  )}
                  <span className="mt-1 block text-xs text-brand underline underline-offset-2">{picked === d.id ? 'Hide details' : 'View details'}</span>
                </button>
                {gapTitle.get(d.gapId) && <span className="mt-1 block text-xs font-normal text-ink-soft">From gap: {gapTitle.get(d.gapId)}</span>}
                {d.selection === 'selected' && <span className="mt-1 block text-xs text-ok">Your direction</span>}
              </th>
              {[d.novelty, d.feasibility, d.impact].map((score, i) => <td key={i} className="p-3 text-ink-soft">{d.assessed === false || score.value === null ? 'Not assessed' : score.value}</td>)}
            </tr>)}</tbody>
          </table>
        </div>}
      </>}
      {list.length === 0 && !b.loadErrors?.verification && <div className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-soft">
        <p>{b.gaps.length
          ? 'No directions yet. Validate a gap to get proposed directions: open a gap on the Gaps tab and choose “Validate this gap”.'
          : 'No directions yet. Validate a gap to get proposed directions. This project has no gaps yet, so find gaps on the Gaps tab first.'}</p>
        {onNavigate && <button type="button" onClick={() => onNavigate('gaps')}
          className="btn-aurora mt-3 inline-flex min-h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold">
          Go to Gaps <ArrowRight aria-hidden size={15} />
        </button>}
      </div>}
      <ul className="space-y-3">
        {list.filter((d) => !compact || d.id === picked).map((d: Direction, i) => {
          const isChosen = d.selection === 'selected'
          return (
            <li key={d.id} style={stagger(i)} className={clsx(CARD, 'relative overflow-hidden !rounded-xl', isChosen && '!border-brand')}>
              {isChosen && <span aria-hidden className="bg-brand absolute inset-y-0 left-0 w-1" />}
              <section ref={compact ? detail : undefined} tabIndex={compact ? -1 : undefined}
                aria-label={`Details: ${d.title}`} className="rounded-sm focus-visible:outline-2 focus-visible:outline-brand">
                {isChosen && <p className="mb-2 text-xs font-medium text-ok">Your direction</p>}
                <h3 className={H3}>{d.title}</h3>
                {!compact && d.unverifiedDraft && <p className="mt-1 text-xs text-ink-soft">Unverified draft — no papers found</p>}
                {d.researchQuestion && <p className="mt-2 rounded-lg border-l-[3px] border-brand bg-canvas px-3 py-2 font-serif text-sm italic text-ink">{d.researchQuestion}</p>}
                {gapTitle.get(d.gapId) && <p className="mt-1.5 text-xs text-ink-faint">From gap: {gapTitle.get(d.gapId)}</p>}
                <button type="button" onClick={() => void choose(d)} aria-pressed={isChosen} disabled={saving !== null}
                  className={clsx('mt-3 inline-flex h-10 items-center gap-1 rounded-lg px-4 text-sm font-medium disabled:opacity-50',
                    isChosen ? 'btn-aurora' : 'border border-line-strong bg-surface text-ink hover:border-brand hover:text-brand')}>
                  {isChosen && <Check aria-hidden size={14} strokeWidth={3} />}
                  {saving === d.id ? 'Saving…' : isChosen ? 'Chosen' : 'Choose this'}
                </button>
                {failedChoice === d.id && <p role="alert" className="mt-2 text-sm text-bad">Could not save your choice. Try again.</p>}
                {d.assessed === false ? (
                  <p className="mt-3 text-xs text-ink-faint">Not scored yet. Novelty, feasibility and impact have not been assessed, so this list is not a ranking.</p>
                ) : (
                  <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))]">
                    <Score label="Novelty" {...d.novelty} i={i} />
                    <Score label="Feasibility" {...d.feasibility} i={i} />
                    <Score label="Impact" {...d.impact} i={i} />
                  </div>
                )}
                {(d.rationale || d.method || (d.resources?.length ?? 0) > 0 || d.contribution || d.uncertainties.length > 0) && (
                  <div className="mt-3 space-y-2 border-t border-line pt-3 text-sm text-ink-soft">
                    {d.rationale && <div><p className={SECTION}>Why</p><p>{d.rationale}</p></div>}
                    {d.method && <div><p className={SECTION}>Method</p><p>{d.method}</p></div>}
                    {(d.resources?.length ?? 0) > 0 && <div><p className={SECTION}>Resources</p><ul className="list-disc pl-4">{d.resources.map((resource, index) => <li key={index}>{resource}</li>)}</ul></div>}
                    {d.contribution && <div><p className={SECTION}>Expected contribution</p><p>{d.contribution}</p></div>}
                    {d.uncertainties.length > 0 && <div><p className={SECTION}>Still uncertain</p><ul className="list-disc pl-4">{d.uncertainties.map((uncertainty, index) => <li key={index}>{uncertainty}</li>)}</ul></div>}
                  </div>
                )}
              </section>
            </li>
          )
        })}
      </ul>
      {list.length > 0 && <NextStep label={<><FileText aria-hidden size={15} /> Write an outline</>}
        onClick={chosen ? () => setOutline(true) : undefined} missing={chosen ? undefined : 'Choose a direction first.'} />}
      {outline && <OutlineModal bundle={b} onClose={closeOutline} />}
    </>
  )
}
