import { useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import clsx from 'clsx'
import { Check, CircleAlert, CircleCheck, CircleMinus, Compass, RotateCcw, X } from 'lucide-react'
import { useBundle, useProject } from '@/store/project'
import { useToast } from '@/components/Toast'
import type { Direction } from '@/types'
import { Badge, Button, Card, EmptyState, PageHeader, ScorePips } from '@/components/ui'
import { GapStatusBadge } from '@/components/badges'

const SCORES = [
  { key: 'novelty', label: 'Novelty' },
  { key: 'feasibility', label: 'Feasibility' },
  { key: 'impact', label: 'Impact' },
] as const

const LEVEL = {
  good: { icon: CircleCheck, cls: 'text-ok', label: 'Good' },
  ok: { icon: CircleMinus, cls: 'text-warn', label: 'Manageable' },
  risk: { icon: CircleAlert, cls: 'text-bad', label: 'Risk' },
}

export function DirectionsPage() {
  const b = useBundle()
  const { hash } = useLocation()
  const list = [...b.directions].sort((x, y) => x.rank - y.rank)

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [hash])

  if (list.length === 0) {
    return (
      <div className="max-w-5xl">
        <PageHeader eyebrow="Step 7 · Directions" title="Research directions" />
        <EmptyState icon={Compass} title="No directions yet">
          Directions are proposed from evidence-supported gaps once validation is done.
        </EmptyState>
      </div>
    )
  }

  return (
    <div className="max-w-6xl">
      <PageHeader eyebrow="Step 7 · Directions" title="Research directions">
        Ranked from the validated gaps. Scores are 1–5 with a reason each — read the reasons, not just the numbers.
      </PageHeader>

      <Card className="mb-8 overflow-x-auto">
        <table className="w-full min-w-[36rem] text-sm">
          <caption className="sr-only">Compare directions</caption>
          <thead>
            <tr className="border-b border-line bg-sunken text-left text-xs">
              <th scope="col" className="w-10 px-4 py-2.5 font-semibold">#</th>
              <th scope="col" className="px-2 py-2.5 font-semibold">Direction</th>
              {SCORES.map((s) => <th key={s.key} scope="col" className="px-2 py-2.5 font-semibold">{s.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {list.map((d) => (
              <tr key={d.id} className={clsx('border-b border-line last:border-0', d.selection === 'dismissed' && 'text-ink-faint')}>
                <td className="tabular px-4 py-3 font-semibold">{d.rank}</td>
                <th scope="row" className="px-2 py-3 text-left font-normal">
                  <a href={`#${d.id}`} className={clsx('font-medium', d.selection === 'dismissed' ? 'text-ink-faint' : 'text-ink')}>{d.title}</a>
                  {d.selection === 'selected' && <Badge tone="ok" icon={Check} className="ml-2">Chosen</Badge>}
                  {d.selection === 'dismissed' && <span className="ml-2 text-xs">(dismissed)</span>}
                </th>
                {SCORES.map((s) => <td key={s.key} className="px-2 py-3"><ScorePips value={d[s.key].value} label={s.label} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <ol className="space-y-6">
        {list.map((d) => <DirectionCard key={d.id} d={d} />)}
      </ol>
    </div>
  )
}

function DirectionCard({ d }: { d: Direction }) {
  const b = useBundle()
  const { setDirection } = useProject()
  const notify = useToast()
  const gap = b.gaps.find((g) => g.id === d.gapId)

  const choose = (selection: Direction['selection'], message: string) => {
    const prev = d.selection
    setDirection(d.id, selection)
    notify(message, { label: 'Undo', run: () => setDirection(d.id, prev) })
  }

  return (
    <li id={d.id} className="scroll-mt-20">
      <Card className={clsx('p-5 sm:p-6', d.selection === 'selected' && 'border-ok ring-1 ring-ok', d.selection === 'dismissed' && 'opacity-70')}>
        <div className="flex flex-wrap items-start gap-3">
          <span className="tabular flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-soft font-display text-lg text-brand">{d.rank}</span>
          <div className="min-w-0 flex-1">
            <h2 className="text-xl">{d.title}</h2>
            {gap && (
              <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-ink-soft">
                From gap: <Link to={`../gaps?gap=${gap.id}`} relative="path">{gap.title}</Link> <GapStatusBadge status={gap.status} />
              </p>
            )}
          </div>
          <div className="flex gap-2">
            {d.selection === 'proposed' && <>
              <Button variant="primary" icon={Check} onClick={() => choose('selected', 'Direction chosen')}>Choose</Button>
              <Button variant="ghost" icon={X} onClick={() => choose('dismissed', 'Direction dismissed')}>Dismiss</Button>
            </>}
            {d.selection !== 'proposed' && (
              <Button icon={RotateCcw} onClick={() => choose('proposed', 'Direction reset to proposed')}>
                {d.selection === 'selected' ? 'Unchoose' : 'Restore'}
              </Button>
            )}
          </div>
        </div>

        <div className="mt-5 rounded-md bg-sunken px-4 py-3">
          <p className="text-xs font-semibold text-ink-soft">Research question</p>
          <p className="mt-0.5 font-serif text-lg leading-snug">{d.researchQuestion}</p>
        </div>

        <dl className="mt-5 grid gap-4 text-sm md:grid-cols-2">
          <div><dt className="font-semibold">Problem</dt><dd className="mt-0.5 text-ink-soft">{d.problemStatement}</dd></div>
          <div><dt className="font-semibold">Why this is supported</dt><dd className="mt-0.5 text-ink-soft">{d.rationale}</dd></div>
          <div><dt className="font-semibold">Suggested method</dt><dd className="mt-0.5 text-ink-soft">{d.method}</dd></div>
          <div><dt className="font-semibold">Expected contribution</dt><dd className="mt-0.5 text-ink-soft">{d.contribution}</dd></div>
        </dl>

        <div className="mt-5 grid gap-5 border-t border-line pt-5 lg:grid-cols-3">
          <section aria-label="Scores" className="space-y-3">
            {SCORES.map((s) => (
              <div key={s.key}>
                <div className="flex items-center justify-between gap-2 text-sm"><span className="font-semibold">{s.label}</span><ScorePips value={d[s.key].value} label={s.label} /></div>
                <p className="mt-0.5 text-xs text-ink-soft">{d[s.key].rationale}</p>
              </div>
            ))}
          </section>
          <section aria-labelledby={`${d.id}-feas`}>
            <h3 id={`${d.id}-feas`} className="mb-2 font-sans text-sm font-semibold">Feasibility factors</h3>
            <ul className="space-y-1.5">
              {d.feasibilityFactors.map((f) => {
                const l = LEVEL[f.level]
                return (
                  <li key={f.label} className="flex gap-2 text-sm">
                    <l.icon aria-hidden size={16} className={clsx('mt-0.5 shrink-0', l.cls)} />
                    <span><span className="font-medium">{f.label}</span> <span className={clsx('text-xs font-semibold', l.cls)}>({l.label})</span> <span className="text-ink-soft">— {f.note}</span></span>
                  </li>
                )
              })}
            </ul>
          </section>
          <section aria-labelledby={`${d.id}-risk`}>
            <h3 id={`${d.id}-risk`} className="mb-2 font-sans text-sm font-semibold">Before you commit</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
              {[...d.counterEvidence, ...d.uncertainties].map((x) => <li key={x}>{x}</li>)}
            </ul>
            <p className="mb-1 mt-3 text-sm font-semibold">Resources needed</p>
            <ul className="flex flex-wrap gap-1">
              {d.resources.map((r) => <li key={r} className="rounded-sm border border-line px-1.5 py-0.5 text-xs text-ink-soft">{r}</li>)}
            </ul>
          </section>
        </div>
      </Card>
    </li>
  )
}
