/**
 * Miniature, non-interactive renderings of real screens, built from the same sample data and
 * components as the app. They are decorative (aria-hidden); the surrounding copy carries the meaning.
 */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { CircleAlert, CircleCheck, CircleDashed, CircleX, Quote } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { analyses, directions, evidence, gaps, papers } from '@/api/mock-data'
import type { MatrixFieldKey, VerificationCheck } from '@/types'
import { Badge, ScorePips } from '@/components/ui'
import { GapStatusBadge, LevelBadge, VerificationBadge } from '@/components/badges'
import { FIELDS, authorsShort } from '@/lib/labels'

function AppFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div aria-hidden className="overflow-hidden rounded-xl border border-line bg-surface shadow-pop">
      <div className="flex items-center gap-1.5 border-b border-line bg-sunken px-3 py-2">
        {[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-line-strong" />)}
        <span className="ml-2 truncate text-xs text-ink-faint">{title}</span>
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </div>
  )
}

const label = (k: MatrixFieldKey) => FIELDS.find((f) => f.key === k)!.label

export function ReaderPreview() {
  const paper = papers[0]
  const cells = analyses[0].cells
  const quote = evidence.find((e) => e.id === cells.sample.evidenceId)!
  return (
    <AppFrame title={`Reader · ${paper.title}`}>
      <div className="mb-3 flex flex-wrap items-center gap-1.5"><LevelBadge level={paper.level} /></div>
      <div className="space-y-2.5">
        {(['problem', 'sample'] as const).map((k) => (
          <div key={k} className={clsx('rounded-lg border px-3.5 py-2.5', k === 'sample' ? 'border-brand ring-1 ring-brand' : 'border-line')}>
            <p className="text-sm font-semibold">{label(k)}</p>
            <p className="mt-0.5 text-sm">{cells[k].value}</p>
            {cells[k].evidenceId && (
              <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-link"><Quote size={12} /> Show quote · {quote.location}</p>
            )}
          </div>
        ))}
        <div className="rounded-md border-l-4 border-brand bg-brand-soft px-3 py-2">
          <p className="font-serif text-[1.0625rem] leading-relaxed">“{quote.quote}”</p>
          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-soft">{quote.location} <VerificationBadge status={quote.verification} /></p>
        </div>
        <div className="rounded-lg border border-line px-3.5 py-2.5">
          <p className="text-sm font-semibold">{label('dataset')}</p>
          <p className="mt-0.5 text-sm">{cells.dataset.value}</p>
        </div>
        <div className="rounded-lg border border-line px-3.5 py-2.5">
          <p className="text-sm font-semibold">{label('futureWork')}</p>
          <p className="mt-0.5 text-sm italic text-ink-faint">Not reported in the paper</p>
        </div>
      </div>
    </AppFrame>
  )
}

export function MatrixPreview() {
  const cols: MatrixFieldKey[] = ['sample', 'limitations']
  const rows = [papers[0], papers[1], papers[3], papers[4]]
  return (
    <AppFrame title="Literature matrix · 6 papers, columns you choose">
      <div className="overflow-hidden rounded-lg border border-line">
        <table className="w-full table-fixed border-collapse text-xs sm:text-sm">
          <thead>
            <tr className="bg-sunken text-left">
              <th className="w-[40%] px-2.5 py-2 font-semibold">Paper</th>
              {cols.map((c) => <th key={c} className="px-2.5 py-2 font-semibold">{label(c)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const cells = analyses.find((a) => a.paperId === p.id)!.cells
              return (
                <tr key={p.id} className="border-t border-line align-top">
                  <td className="px-2.5 py-2">
                    <p className="line-clamp-2 font-medium leading-snug">{p.title}</p>
                    <p className="mt-0.5 text-[11px] text-ink-faint">{authorsShort(p.authors)} · {p.year}</p>
                  </td>
                  {cols.map((c) => (
                    <td key={c} className="px-2.5 py-2">
                      {cells[c].value !== null
                        ? <span className="line-clamp-3 leading-snug">{cells[c].value}</span>
                        : <span className="italic text-ink-faint">Not reported</span>}
                      {cells[c].evidenceId && <Quote size={11} className="mt-1 text-src-paper" />}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-3 flex items-center gap-4 text-xs text-ink-soft">
        <span className="flex items-center gap-1"><Quote size={12} className="text-src-paper" /> Backed by a quote</span>
        <span><span className="italic text-ink-faint">Not reported</span> = the paper does not say</span>
      </p>
    </AppFrame>
  )
}

const CHECK: Record<VerificationCheck['result'], { icon: LucideIcon; cls: string; text: string }> = {
  pass: { icon: CircleCheck, cls: 'text-ok', text: 'Passed' },
  warn: { icon: CircleAlert, cls: 'text-warn', text: 'Warning' },
  fail: { icon: CircleX, cls: 'text-bad', text: 'Failed' },
  pending: { icon: CircleDashed, cls: 'text-ink-faint', text: 'Not run yet' },
}

export function GapPreview() {
  const gap = gaps[0]
  const link = gap.links[0]
  const ev = evidence.find((e) => e.id === link.evidenceId)!
  return (
    <AppFrame title="Research gaps · Validate">
      <div className="mb-2 flex flex-wrap items-center gap-1.5"><GapStatusBadge status={gap.status} /><Badge>{gap.type}</Badge></div>
      <p className="font-display text-lg leading-snug">{gap.title}</p>
      <div className="mt-3 rounded-lg border border-line border-l-4 border-l-ok px-3.5 py-2.5">
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          <Badge tone="ok">Author statement</Badge><VerificationBadge status={ev.verification} />
        </div>
        <p className="font-serif text-[1.0625rem] leading-relaxed">“{ev.quote}”</p>
      </div>
      <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
        {gap.checks.slice(0, 4).map((c) => {
          const k = CHECK[c.result]
          return (
            <li key={c.id} className="flex items-center gap-2.5 px-3.5 py-2 text-sm">
              <k.icon size={16} className={clsx('shrink-0', k.cls)} />
              <span className="flex-1">{c.label}</span>
              <span className={clsx('text-xs font-semibold', k.cls)}>{k.text}</span>
            </li>
          )
        })}
      </ul>
    </AppFrame>
  )
}

export function DirectionPreview() {
  const d = directions[0]
  return (
    <AppFrame title="Research directions · #1">
      <p className="font-display text-lg leading-snug">{d.title}</p>
      <div className="mt-3 rounded-md bg-sunken px-3.5 py-2.5">
        <p className="text-xs font-semibold text-ink-soft">Research question</p>
        <p className="mt-0.5 font-serif text-[1.0625rem] leading-snug">{d.researchQuestion}</p>
      </div>
      <div className="mt-4 space-y-3">
        {([['Novelty', d.novelty], ['Feasibility', d.feasibility], ['Impact', d.impact]] as const).map(([name, s]) => (
          <div key={name}>
            <div className="flex items-center justify-between text-sm"><span className="font-semibold">{name}</span>{s.value === null ? <span>Not assessed</span> : <ScorePips value={s.value} label={name} />}</div>
            <p className="mt-0.5 text-xs text-ink-soft">{s.rationale}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 flex gap-2 border-t border-line pt-3">
        <span className="inline-flex h-8 items-center rounded-md bg-brand px-3 text-sm font-medium text-white">Choose</span>
        <span className="inline-flex h-8 items-center rounded-md px-3 text-sm text-ink-soft">Dismiss</span>
      </div>
    </AppFrame>
  )
}
