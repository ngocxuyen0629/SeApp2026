import { useState } from 'react'
import clsx from 'clsx'
import { Quote, X } from 'lucide-react'
import { verifyEvidence } from '@/api/client'
import { VerificationBadge } from '@/components/badges'
import { FIELDS, authorsShort } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { Evidence, MatrixFieldKey, Paper } from '@/types'
import { AskButton, RankBadge, SECTION, Stat, StatRow, Toolbar, byRank } from './shared'

interface Picked { paperId: string; field: MatrixFieldKey }

/**
 * The comparison table. A cell that came with a quote is a button; picking it opens the quote, where it came from and
 * the user's own check of it, beside the table when there is room and under it otherwise.
 */
export function MatrixPanel({ wide, onAsk }: { wide: boolean; onAsk: (text: string) => void }) {
  const { bundle, thinking } = useProject()
  const b = bundle!
  const [picked, setPicked] = useState<Picked | null>(null)
  const quotes = new Map(b.evidence.map((e) => [e.id, e]))
  const rows = b.analyses.map((a) => ({ a, paper: b.papers.find((p) => p.id === a.paperId)! })).filter((r) => r.paper)
    .sort((x, y) => byRank(x.paper, y.paper))

  const cells = rows.flatMap((r) => FIELDS.map((f) => r.a.cells[f.key]))
  const reported = cells.filter((c) => c?.value).length
  const checked = b.evidence.filter((e) => e.verification === 'verified').length

  const current = picked ? rows.find((r) => r.a.paperId === picked.paperId) : undefined
  const evidence = current && picked ? quotes.get(current.a.cells[picked.field]?.evidenceId ?? '') : undefined
  const panel = current && picked && evidence
    ? <EvidencePanel evidence={evidence} paper={current.paper} field={picked.field} onClose={() => setPicked(null)} />
    : null

  return (
    <>
      <StatRow>
        <Stat label="Papers compared" value={rows.length} />
        <Stat label="Fields reported" value={cells.length ? `${Math.round((reported / cells.length) * 100)}%` : '0%'} hint={`${reported} of ${cells.length} cells`} tone="brand" />
        <Stat label="Quotes checked" value={`${checked}/${b.evidence.length}`} hint="By you" />
        <Stat label="Not reported" value={cells.length - reported} hint="Left empty on purpose" />
      </StatRow>
      <Toolbar action={<AskButton busy={thinking} onClick={() => onAsk('Compare methods')}>Compare included papers</AskButton>}>
        <p className="text-sm text-ink-soft">Empty cells mean the paper does not say. Pick a value to see the quote behind it.</p>
      </Toolbar>

      <div className={clsx(wide ? 'flex items-start gap-4' : 'space-y-3')}>
        <div className="card-in min-w-0 flex-1 overflow-x-auto rounded-2xl border border-line bg-surface">
          <table className="w-max min-w-full border-collapse text-left text-sm">
            <caption className="sr-only">Papers compared across research fields. “Not reported” means the paper does not say.</caption>
            <thead>
              <tr className="border-b border-line bg-sunken text-xs">
                <th scope="col" className="sticky left-0 z-10 w-56 min-w-56 max-w-56 border-r border-line bg-sunken px-3 py-2.5 font-semibold">Paper</th>
                {FIELDS.map((f) => <th key={f.key} scope="col" className="w-60 px-3 py-2.5 font-semibold" title={f.hint}>{f.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ a, paper }) => (
                <tr key={a.paperId} className="group border-b border-line align-top transition-colors last:border-0 hover:bg-brand-soft/50">
                  <th scope="row" className="sticky left-0 z-10 w-56 min-w-56 max-w-56 border-r border-line bg-surface px-3 py-2.5 text-left text-xs font-medium transition-colors group-hover:bg-brand-soft">
                    {paper.rank && <RankBadge rank={paper.rank} />} {paper.title}
                    <span className="mt-1 block font-normal text-ink-faint">{authorsShort(paper.authors)}, {paper.year}</span>
                  </th>
                  {FIELDS.map((f) => {
                    const cell = a.cells[f.key]
                    const v = cell?.value
                    const ev = cell?.evidenceId ? quotes.get(cell.evidenceId) : undefined
                    const on = picked?.paperId === a.paperId && picked.field === f.key
                    return (
                      <td key={f.key} className={clsx('px-3 py-2.5 text-xs leading-relaxed', on && 'bg-brand-soft')}>
                        {!v ? <span className="text-ink-faint">Not reported</span> : ev ? (
                          <button type="button" aria-pressed={on} aria-label={`${v} (show source quote)`}
                            onClick={() => setPicked(on ? null : { paperId: a.paperId, field: f.key })}
                            className="group/cell -mx-1.5 flex w-full items-start gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-brand-soft focus-visible:bg-brand-soft">
                            <span className="min-w-0 flex-1">{v}</span>
                            <Quote aria-hidden size={12} className={clsx('mt-0.5 shrink-0 transition-colors', ev.verification === 'verified' ? 'text-ok' : ev.verification === 'rejected' ? 'text-bad' : 'text-ink-faint group-hover/cell:text-brand')} />
                          </button>
                        ) : v}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {panel && <div className={clsx(wide && 'sticky top-0 w-80 shrink-0')}>{panel}</div>}
      </div>
    </>
  )
}

/** The source quote behind a matrix cell, with the user's own check of it. */
function EvidencePanel({ evidence, paper, field, onClose }: { evidence: Evidence; paper: Paper; field: MatrixFieldKey; onClose: () => void }) {
  const { bundle, refresh } = useProject()
  const [busy, setBusy] = useState(false)
  const set = async (status: 'verified' | 'rejected' | 'unchecked') => {
    setBusy(true)
    try { await verifyEvidence(bundle!.project.id, evidence.id, status); await refresh() } catch { /* status stays as it was */ } finally { setBusy(false) }
  }
  const label = FIELDS.find((f) => f.key === field)?.label
  return (
    <aside aria-label="Source quote" className="card-in rounded-2xl border border-brand/30 bg-surface p-4 shadow-pop">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className={SECTION}>Source quote · {label}</p>
          <p className="mt-1 text-sm font-medium leading-snug">{paper.title}</p>
          <p className="text-xs text-ink-faint">{authorsShort(paper.authors)}, {paper.year}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close quote" className="inline-flex size-8 items-center justify-center rounded-full text-ink-faint hover:bg-sunken hover:text-ink">
          <X aria-hidden size={15} />
        </button>
      </div>
      <blockquote className="mt-3 rounded-lg border-l-2 border-brand bg-canvas px-3 py-2.5 font-serif text-sm leading-relaxed text-ink-soft">“{evidence.quote}”</blockquote>
      <p className="mt-2 text-xs text-ink-faint">{evidence.location ? `Location: ${evidence.location}` : 'No location was reported for this quote.'}</p>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <VerificationBadge status={evidence.verification} />
        <button type="button" disabled={busy} onClick={() => set(evidence.verification === 'verified' ? 'unchecked' : 'verified')} aria-pressed={evidence.verification === 'verified'}
          className="h-7 rounded-full border border-line-strong px-3 text-xs font-medium text-ink-soft hover:border-brand hover:text-brand disabled:opacity-50">
          {evidence.verification === 'verified' ? 'Undo' : 'It matches'}
        </button>
        {evidence.verification !== 'rejected' && (
          <button type="button" disabled={busy} onClick={() => set('rejected')}
            className="h-7 rounded-full border border-line-strong px-3 text-xs font-medium text-ink-soft hover:border-bad hover:text-bad disabled:opacity-50">
            It does not match
          </button>
        )}
      </div>
    </aside>
  )
}
