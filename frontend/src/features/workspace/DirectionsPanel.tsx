import clsx from 'clsx'
import { Check } from 'lucide-react'
import { useProject } from '@/store/project'
import type { Direction } from '@/types'
import { CARD, H3, SECTION, Stat, StatRow, stagger } from './shared'

function Score({ label, value, i, rationale }: { label: string; value: number | null; i: number; rationale: string }) {
  return (
    <span>
    <span className="flex items-center justify-between gap-3 sm:justify-start" role="img" aria-label={`${label}: ${value === null ? 'Not assessed' : `${value} out of 5`}`}>
      <span aria-hidden className="w-20 text-xs text-ink-soft">{label}</span>
      <span aria-hidden className="flex gap-0.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={clsx('pip-in h-2 w-4 rounded-[3px]', value !== null && n <= value ? 'bg-brand' : 'bg-line')} style={stagger(i + n)} />
        ))}
      </span>
      <span aria-hidden className="tabular text-sm font-semibold">{value ?? '—'}</span>
    </span>
    {value === null && <span className="mt-1 block text-xs text-ink-faint">Not assessed{rationale ? ` — ${rationale}` : ''}</span>}
    {value !== null && rationale && <span className="mt-1 block text-xs text-ink-faint">{rationale}</span>}
    </span>
  )
}

export function DirectionsPanel() {
  const { bundle, setDirection, refresh } = useProject()
  const b = bundle!
  const list = [...b.directions].sort((a, c) => a.rank - c.rank)
  const chosen = list.filter((d) => d.selection === 'selected').length
  const gapTitle = new Map(b.gaps.map((g) => [g.id, g.title]))
  return (
    <>
      {b.loadErrors?.verification && <p role="alert" className="mb-3 rounded-xl bg-bad-bg p-3 text-sm text-bad">
        Saved verification could not be loaded. These are basic direction details.{' '}
        <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading verification</button>
      </p>}
      <StatRow>
        <Stat label="Directions" value={list.length} />
        <Stat label="Chosen" value={chosen} tone="brand" hint="You pick one" />
        <Stat label="Gaps covered" value={new Set(list.map((d) => d.gapId)).size} />
        <Stat label="Scored" value={list.filter((d) => d.assessed !== false).length} hint={list.some((d) => d.assessed !== false) ? 'Out of 5 each' : 'Not available yet'} />
      </StatRow>
      <p className="mb-3 text-sm text-ink-soft">Each direction came out of a gap. Choose the one you want to pursue; the final decision is yours.</p>
      <ul className="space-y-3">
        {list.map((d: Direction, i) => {
          const isChosen = d.selection === 'selected'
          return (
            <li key={d.id} style={stagger(i)} className={clsx(CARD, 'relative overflow-hidden', isChosen && '!border-brand/50')}>
              {isChosen && <span aria-hidden className="bg-brand absolute inset-y-0 left-0 w-1" />}
              <div className="flex items-start gap-3">
                {d.assessed !== false && <span aria-hidden className="font-display text-5xl leading-none text-brand">{d.rank}</span>}
                <div className="min-w-0 flex-1">
                  <h3 className={H3}>{d.title}</h3>
                  {d.researchQuestion && <p className="mt-1.5 font-serif text-sm italic text-ink-soft">{d.researchQuestion}</p>}
                  {gapTitle.get(d.gapId) && <p className="mt-1.5 text-xs text-ink-faint">From gap: {gapTitle.get(d.gapId)}</p>}
                </div>
                <button type="button" onClick={() => setDirection(d.id, isChosen ? 'proposed' : 'selected')} aria-pressed={isChosen}
                  className={clsx('inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-4 text-sm font-medium transition-[background-color,color,transform] duration-200 active:scale-90',
                    isChosen ? 'btn-aurora text-night' : 'border border-line-strong text-ink-soft hover:border-brand hover:text-brand')}>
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
