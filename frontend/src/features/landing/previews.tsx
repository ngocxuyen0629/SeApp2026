/**
 * Miniature, non-interactive renderings of real screens, built from the same sample data and
 * components as the app. They are decorative (aria-hidden); the surrounding copy carries the meaning.
 */
import type { ReactNode } from 'react'
import { Quote } from 'lucide-react'
import { analyses, directions, evidence, gaps, papers } from '@/api/mock-data'
import type { MatrixFieldKey } from '@/types'
import { Badge, ScorePips } from '@/components/ui'
import { GapStatusBadge, VerificationBadge } from '@/components/badges'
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

export function MatrixPreview() {
  const cols: MatrixFieldKey[] = ['sample', 'limitations']
  const rows = [papers[0], papers[1], papers[3]]
  const sampleQuote = analyses[0].cells.sample.evidenceId
  const quote = evidence.find((e) => e.id === sampleQuote)!
  return (
    <AppFrame title="Compare papers · columns you choose">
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
      <div className="mt-3 rounded-lg border border-brand/30 px-3.5 py-2.5">
        <p className="text-xs font-semibold text-ink-soft">Source quote · {label('sample')}</p>
        <p className="mt-1 font-serif text-[1.0625rem] leading-snug">“{quote.quote}”</p>
        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-soft">{quote.location} <VerificationBadge status={quote.verification} /></p>
        <div className="mt-2 flex gap-1.5">
          <span className="inline-flex h-7 items-center rounded-full border border-line-strong px-3 text-xs font-medium text-ink-soft">It matches</span>
          <span className="inline-flex h-7 items-center rounded-full border border-line-strong px-3 text-xs font-medium text-ink-soft">It does not match</span>
        </div>
      </div>
    </AppFrame>
  )
}

export function GapPreview() {
  const gap = gaps[0]
  const link = gap.links[0]
  const ev = evidence.find((e) => e.id === link.evidenceId)!
  const paper = papers.find((p) => p.id === ev.paperId)
  return (
    <AppFrame title="Research gaps · Validate">
      <div className="mb-2 flex flex-wrap items-center gap-1.5"><Badge tone="brand">{gap.type}</Badge><GapStatusBadge status={gap.status} /></div>
      <p className="font-display text-lg leading-snug">{gap.title}</p>
      <p className="mt-2 text-xs font-medium text-brand">{link.claimKind === 'system_inference' ? 'AI-inferred opportunity · not a proven gap' : 'Author-stated limitation'}</p>
      <div className="mt-3 rounded-lg border border-line px-3.5 py-2.5">
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          <span className="rounded-sm bg-ok-bg px-1.5 py-0.5 text-[0.7rem] font-medium text-ok">Supports</span>
          {paper && <span className="min-w-0 truncate text-xs text-ink-faint">{paper.title}</span>}
        </div>
        <p className="font-serif text-[1.0625rem] leading-relaxed">“{ev.quote}”</p>
      </div>
      <span className="mt-3 inline-flex h-9 items-center rounded-full bg-brand px-4 text-sm font-semibold text-white">Validate this gap</span>
      <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
        <span className="inline-flex h-8 items-center rounded-full border border-line-strong px-3.5 text-sm text-ink-soft">Supported</span>
        <span className="inline-flex h-8 items-center rounded-full border border-line-strong px-3.5 text-sm text-ink-soft">Not supported</span>
      </div>
    </AppFrame>
  )
}

export function DirectionPreview() {
  const d = directions[0]
  return (
    <AppFrame title="Research directions">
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
        <span className="inline-flex h-8 items-center rounded-md bg-brand px-3 text-sm font-medium text-white">Choose this</span>
      </div>
    </AppFrame>
  )
}
