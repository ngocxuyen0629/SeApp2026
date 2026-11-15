import clsx from 'clsx'
import { useState } from 'react'
import { Check } from 'lucide-react'
import { useProject } from '@/store/project'
import type { Direction } from '@/types'
import { CARD, H3, SECTION, Stat, StatRow, stagger } from './shared'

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

export function DirectionsPanel({ compact = false }: { compact?: boolean }) {
  const { bundle, setDirection, refresh } = useProject()
  const b = bundle!
  const list = [...b.directions].sort((a, c) => a.rank - c.rank)
  const chosen = list.filter((d) => d.selection === 'selected').length
  const gapTitle = new Map(b.gaps.map((g) => [g.id, g.title]))
  const [picked, setPicked] = useState<string | null>(null)
  return (
    <>
      {b.loadErrors?.verification && <p role="alert" className="mb-3 rounded-xl bg-bad-bg p-3 text-sm text-bad">
        Saved verification could not be loaded. These are basic direction details.{' '}
        <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading verification</button>
      </p>}
      {!compact && <><header className="mb-4 rounded-xl border border-line bg-surface p-4">
        <p className={SECTION}>Research direction formulation</p>
        <h2 className="mt-1 font-sans text-xl font-semibold tracking-normal text-ink">Directions &amp; research questions</h2>
        <p className="mt-1.5 text-sm text-ink-soft">Each direction came out of a gap, with the question it would answer and how it scores. The final decision is yours.</p>
      </header>
      <StatRow>
        <Stat label="Directions" value={list.length} />
        <Stat label="Chosen" value={chosen} tone="brand" hint="You pick one" />
        <Stat label="Gaps covered" value={new Set(list.map((d) => d.gapId)).size} />
        <Stat label="Scored" value={list.filter((d) => d.assessed !== false).length} hint={list.some((d) => d.assessed !== false) ? 'Out of 5 each' : 'Not available yet'} />
      </StatRow></>}
      {compact && <>
        <p className="mb-3 text-sm text-ink-soft">Open a direction to see its research question, assessment and selection controls.</p>
        {list.length === 0 && <p className="mb-3 text-sm text-ink-faint">No directions yet. Ask the AI to suggest directions after reviewing the research gaps.</p>}
        <div role="region" aria-label="Research directions table" tabIndex={0} className="mb-3 overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Proposed research directions and their assessments. Scores are out of five.</caption>
            <thead className="bg-sunken text-xs text-ink-soft"><tr><th scope="col" className="p-3">Direction</th><th scope="col" className="p-3">Novelty / 5</th><th scope="col" className="p-3">Feasibility / 5</th><th scope="col" className="p-3">Impact / 5</th></tr></thead>
            <tbody>{list.map((d) => <tr key={d.id} className="border-t border-line align-top">
              <th scope="row" className="p-3 font-medium"><button type="button" aria-expanded={picked === d.id} onClick={() => setPicked(picked === d.id ? null : d.id)} className="min-h-10 text-left text-brand underline-offset-4 hover:underline">{d.title}</button>{d.selection === 'selected' && <span className="block text-xs text-ok">Your direction</span>}</th>
              {[d.novelty, d.feasibility, d.impact].map((score, i) => <td key={i} className="p-3 text-ink-soft">{d.assessed === false || score.value === null ? 'Not assessed' : score.value}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </>}
      <ul className="space-y-3">
        {list.filter((d) => !compact || d.id === picked).map((d: Direction, i) => {
          const isChosen = d.selection === 'selected'
          return (
            <li key={d.id} style={stagger(i)} className={clsx(CARD, 'relative overflow-hidden !rounded-xl', isChosen && '!border-brand')}>
              {isChosen && <span aria-hidden className="bg-brand absolute inset-y-0 left-0 w-1" />}
              {(isChosen || (d.assessed !== false && d.rank === 1)) && (
                <p className="mb-2"><span className="inline-flex rounded-md bg-brand px-2 py-0.5 font-mono text-[0.68rem] uppercase tracking-[0.06em] text-white">{isChosen ? 'Your direction' : 'Top ranked'}</span></p>
              )}
              <div className="flex items-start gap-3">
                {d.assessed !== false && <span aria-hidden className="font-display text-5xl leading-none text-brand">{d.rank}</span>}
                <div className="min-w-0 flex-1">
                  <h3 className={H3}>{d.title}</h3>
                  {d.researchQuestion && <p className="mt-2 rounded-lg border-l-[3px] border-brand bg-canvas px-3 py-2 font-serif text-sm italic text-ink">{d.researchQuestion}</p>}
                  {gapTitle.get(d.gapId) && <p className="mt-1.5 text-xs text-ink-faint">From gap: {gapTitle.get(d.gapId)}</p>}
                </div>
                <button type="button" onClick={() => setDirection(d.id, isChosen ? 'proposed' : 'selected')} aria-pressed={isChosen}
                  className={clsx('inline-flex h-9 shrink-0 items-center gap-1 rounded-lg px-4 text-sm font-medium transition-[background-color,color,transform] duration-200 active:scale-90',
                    isChosen ? 'btn-aurora' : 'border border-line-strong bg-surface text-ink hover:border-brand hover:text-brand')}>
                  {isChosen && <Check aria-hidden size={14} strokeWidth={3} />}{isChosen ? 'Chosen' : 'Choose this'}
                </button>
              </div>
              {d.assessed === false ? (
                <p className="mt-3 text-xs text-ink-faint">Not scored yet. Novelty, feasibility and impact have not been assessed, so this list is not a ranking.</p>
              ) : (
                <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))]">
                  <Score label="Novelty" {...d.novelty} i={i} />
                  <Score label="Feasibility" {...d.feasibility} i={i} />
                  <Score label="Impact" {...d.impact} i={i} />
                </div>
              )}
              {(d.rationale || d.method || d.uncertainties.length > 0) && (
                <div className="mt-3 space-y-2 border-t border-line pt-3 text-sm text-ink-soft">
                  {d.rationale && <div><p className={SECTION}>Why</p><p>{d.rationale}</p></div>}
                  {d.method && <div><p className={SECTION}>Method</p><p>{d.method}</p></div>}
                  {d.uncertainties.length > 0 && <div><p className={SECTION}>Still uncertain</p><p>{d.uncertainties.join('; ')}</p></div>}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
