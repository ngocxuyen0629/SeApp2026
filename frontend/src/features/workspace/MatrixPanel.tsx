import { useId, useState } from 'react'
import clsx from 'clsx'
import { ArrowRight, CheckCircle2, FileText, Quote, X } from 'lucide-react'
import { describeError, verifyEvidence } from '@/api/client'
import { VerificationBadge } from '@/components/badges'
import { DEFAULT_MATRIX_FIELDS, FIELDS, authorsShort } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { Evidence, MatrixFieldKey, Paper } from '@/types'
import { NextStep } from './GapsPanel'
import { AskButton, BusyNotice, RankBadge, SECTION, Toolbar, byRank } from './shared'

interface Picked { paperId: string; field: MatrixFieldKey }

/** The columns the user chose for a project's matrix, kept in this browser; the key columns when none were saved. */
const columnsKey = (projectId: string) => `seapp.matrix-columns.${projectId}`
function savedColumns(projectId: string): MatrixFieldKey[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(columnsKey(projectId)) ?? 'null')
    const known = Array.isArray(raw) ? FIELDS.map((f) => f.key).filter((k) => raw.includes(k)) : []
    return known.length ? known : DEFAULT_MATRIX_FIELDS
  } catch { return DEFAULT_MATRIX_FIELDS }
}
function saveColumns(projectId: string, columns: MatrixFieldKey[]) {
  try { localStorage.setItem(columnsKey(projectId), JSON.stringify(columns)) } catch { /* Storage may be unavailable. */ }
}

/**
 * The comparison table. A cell that came with a quote is a button; picking it opens the quote, where it came from and
 * the user's own check of it, beside the table when there is room and under it otherwise.
 */
export function MatrixPanel({ wide, onAsk, onNext, compact = false }: {
  wide: boolean
  onAsk: (text: string) => void
  /** The hand-off to Gaps: runs the gap search ('Show research gaps') when no gaps exist yet, otherwise only opens Gaps. */
  onNext?: () => void
  compact?: boolean
}) {
  const { bundle, thinking, refresh, benchmarkSelection } = useProject()
  const b = bundle!
  const compareReasonId = useId()
  const [picked, setPicked] = useState<Picked | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const projectId = b.project.id
  const [chosen, setChosen] = useState(() => ({ projectId, columns: savedColumns(projectId) }))
  const columns = chosen.projectId === projectId ? chosen.columns : savedColumns(projectId)
  const setColumns = (next: (v: MatrixFieldKey[]) => MatrixFieldKey[]) => {
    const value = next(columns)
    saveColumns(projectId, value)
    setChosen({ projectId, columns: value })
  }
  const fields = FIELDS.filter((f) => columns.includes(f.key))
  const quotes = new Map(b.evidence.map((e) => [e.id, e]))
  const allRows = b.analyses.map((a) => ({ a, paper: b.papers.find((p) => p.id === a.paperId)! })).filter((r) => r.paper)
    .sort((x, y) => byRank(x.paper, y.paper))
  const rows = allRows.filter(({ paper, a }) =>
    `${paper.title} ${paper.authors.join(' ')} ${paper.year}`.toLowerCase().includes(query.trim().toLowerCase())
    && (filter !== 'selected' || paper.selection === 'selected')
    && (filter !== 'missing' || FIELDS.some((f) => !a.cells[f.key]?.value)))
  const pending = b.papers.filter((p) => p.selection === 'selected' && !b.analyses.some((a) => a.paperId === p.id)).length

  const cells = allRows.flatMap((r) => FIELDS.map((f) => r.a.cells[f.key]))
  const reported = cells.filter((c) => c?.value).length
  const pct = cells.length ? Math.round((reported / cells.length) * 100) : 0
  const checked = b.evidence.filter((e) => e.verification === 'verified').length
  const includedTotal = b.papers.filter((p) => p.selection === 'selected').length
  // With saved gaps the next action only opens them; without, `onNext` is expected to run the gap search.
  const hasGaps = b.gaps.length > 0
  const includedDone = b.papers.filter((p) => p.selection === 'selected' && b.analyses.some((a) => a.paperId === p.id)).length

  // Without an included paper there is nothing to compare, unless a benchmark from a search is chosen on the Papers tab.
  const canCompare = includedTotal > 0 || !!benchmarkSelection
  const compareLabel = includedTotal === 0 && benchmarkSelection ? `Compare ${benchmarkSelection.benchmark} benchmark scores`
    : includedTotal > 0 && includedDone === includedTotal && !benchmarkSelection ? 'Compare again' : 'Compare included papers'
  const emptyCells = (
    <details className="mt-2 text-xs text-ink-soft">
      <summary className="inline-block cursor-pointer rounded font-medium text-brand">About empty cells</summary>
      <p className="mt-1">{reported} of {cells.length} cells reported · {cells.length - reported} not reported. Empty cells mean the paper does not say.</p>
    </details>
  )

  const current = picked && columns.includes(picked.field) ? rows.find((r) => r.a.paperId === picked.paperId) : undefined
  const evidence = current && picked ? quotes.get(current.a.cells[picked.field]?.evidenceId ?? '') : undefined
  const panel = current && picked
    ? <EvidencePanel key={`${current.paper.id}-${picked.field}`} evidence={evidence} value={current.a.cells[picked.field]?.value ?? ''} paper={current.paper} field={picked.field} onClose={() => setPicked(null)} />
    : null

  return (
    <>
      {!compact && <header className="tab-hero mb-4">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-72">
            <p className={SECTION}>Compare papers</p>
            <h2 className="mt-1 font-sans text-xl font-semibold tracking-normal text-ink">Comparison matrix</h2>
          </div>
          {includedTotal > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1.5 font-mono text-xs text-ok">
              <CheckCircle2 aria-hidden size={14} />{includedDone}/{includedTotal} included papers compared
            </span>
          )}
        </div>
        <p className="mt-1.5 text-sm text-ink-soft">See what each paper reports side by side. Pick a value to see the quote behind it and check it yourself.</p>
      </header>}
      {compact && <section aria-label="Compare papers" className="mb-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-sans text-lg font-semibold tracking-normal text-ink">Compare papers</h2>
        <p className="mt-0.5 text-sm text-ink-soft">See what each included paper reports side by side. Pick a value to see the quote behind it.</p>
        {emptyCells}
      </section>}
      {b.loadErrors?.matrix && <div role="alert" className="mb-3 rounded-xl border border-bad/30 bg-bad-bg p-3 text-sm text-bad">Paper ranking couldn’t be loaded; the comparison is still shown. <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading matrix</button></div>}
      {!compact && <div aria-label="Comparison summary" className="mb-4">
        <div className="grid grid-cols-3 gap-2.5">
          <SummaryTile label="papers compared" value={allRows.length} />
          <SummaryTile label="fields reported" value={`${pct}%`} bar={pct} />
          <SummaryTile label="quotes checked" value={`${checked}/${b.evidence.length}`} bar={b.evidence.length ? Math.round((checked / b.evidence.length) * 100) : 0} tone="ok" />
        </div>
        {emptyCells}
      </div>}
      <Toolbar action={<div className="flex flex-col items-end gap-1">
        <AskButton busy={thinking} disabled={!canCompare} describedBy={canCompare ? undefined : compareReasonId} onClick={() => onAsk('Compare methods')}>{compareLabel}</AskButton>
        {!canCompare && <p id={compareReasonId} className="text-xs text-ink-soft">Include papers on the Papers tab first.</p>}
      </div>}>
        <p className="flex items-center gap-1.5 text-sm text-ink-soft"><Quote aria-hidden size={14} className="shrink-0 text-brand" />Pick a value to see the quote behind it.</p>
      </Toolbar>
      {pending > 0 && <p className="mb-3 rounded-xl border border-line bg-sunken px-3 py-2 text-sm text-ink-soft">{pending} included {pending === 1 ? 'paper is' : 'papers are'} not compared yet. Use “Compare included papers” to add {pending === 1 ? 'it' : 'them'}.</p>}
      <BusyNotice active={thinking} />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 text-xs font-medium text-ink-soft">Search compared papers
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title, author or year"
            className="mt-1 h-9 w-full min-w-40 rounded-lg border border-line-strong bg-surface px-3 text-sm outline-none focus:border-brand" />
        </label>
        <label className="text-xs font-medium text-ink-soft">Paper filter
          <select value={filter} onChange={(e) => setFilter(e.target.value)} className="mt-1 block h-9 rounded-lg border border-line-strong bg-surface px-2 text-sm outline-none focus:border-brand">
            <option value="all">All compared papers</option><option value="selected">Included papers</option><option value="missing">Missing reported fields</option>
          </select>
        </label>
      </div>
      <details className="mb-3 rounded-xl border border-line bg-surface px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium text-ink-soft">Visible columns · {fields.length}/{FIELDS.length}</summary>
        <fieldset className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
          <legend className="sr-only">Matrix columns</legend>
          {FIELDS.map((f) => <label key={f.key} className={clsx('flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors', columns.includes(f.key) ? 'border-brand/40 bg-brand-soft text-ink' : 'border-line-strong text-ink-soft')}>
            <input type="checkbox" checked={columns.includes(f.key)} disabled={columns.length === 1 && columns.includes(f.key)}
              onChange={() => setColumns((v) => v.includes(f.key) ? v.filter((k) => k !== f.key) : [...v, f.key])} className="accent-brand" />{f.label}
          </label>)}
        </fieldset>
      </details>
      <p role="status" className="mb-2 text-xs text-ink-faint">Showing {rows.length} of {allRows.length} compared papers</p>
      {rows.length === 0 && <div className="mb-3 rounded-xl border border-dashed border-line-strong p-4 text-sm text-ink-soft">
        {allRows.length === 0 ? 'No papers compared yet. Include papers in the Papers tab, then use “Compare included papers”.' : <>No compared paper matches these filters. <button type="button" onClick={() => { setQuery(''); setFilter('all') }} className="font-medium text-brand underline">Clear filters</button></>}
      </div>}

      <div className={clsx('min-w-0', wide ? 'xl:flex xl:items-start xl:gap-4' : 'space-y-3')}>
        <div role="region" aria-label="Scrollable research matrix" tabIndex={0} className="card-in max-h-[70vh] min-w-0 flex-1 overflow-auto rounded-2xl bg-surface shadow-[var(--shadow-card)] focus-visible:outline-2 focus-visible:outline-brand">
          <table className="w-max min-w-full border-collapse text-left text-sm">
            <caption className="sr-only">Papers compared across research fields. “Not reported” means the paper does not say.</caption>
            <thead className="sticky top-0 z-20 shadow-[0_1px_0_var(--color-line)]">
              <tr className="border-b-2 border-brand/25 bg-brand-soft font-mono text-[0.68rem] uppercase tracking-[0.07em] text-brand">
                <th scope="col" className="sticky left-0 z-30 w-60 min-w-60 max-w-60 border-r border-line bg-brand-soft px-4 py-3 font-semibold">Paper</th>
                {fields.map((f) => <th key={f.key} scope="col" className="w-64 min-w-64 px-4 py-3 font-semibold" title={f.hint}>{f.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ a, paper }) => (
                <tr key={a.paperId} className="group border-b border-line align-top transition-colors even:bg-sunken/50 last:border-0 hover:bg-brand-soft/60">
                  <th scope="row" className="sticky left-0 z-10 w-60 min-w-60 max-w-60 border-r border-line bg-surface px-4 py-3.5 text-left transition-colors group-even:bg-sunken group-hover:bg-brand-soft">
                    <span className="mb-1.5 flex flex-wrap items-center gap-1.5">
                      {paper.rank && <RankBadge rank={paper.rank} />}
                      {paper.relevance > 0 && <span className="tabular rounded bg-ok-bg px-1.5 py-0.5 font-mono text-[0.68rem] font-semibold text-ok">{paper.relevance}% match</span>}
                      {paper.venue && <span className="truncate rounded bg-sunken px-1.5 py-0.5 font-mono text-[0.68rem] font-normal text-ink-faint">{paper.venue} {paper.year}</span>}
                    </span>
                    <span className="block text-[13px] font-semibold leading-snug text-brand">{paper.title}</span>
                    <span className="mt-1.5 block text-xs font-normal text-ink-soft">{authorsShort(paper.authors)}, {paper.year}</span>
                    {paper.doi && <span className="mt-1 block truncate font-mono text-[0.68rem] font-normal text-ink-faint">DOI: {paper.doi}</span>}
                  </th>
                  {fields.map((f) => {
                    const cell = a.cells[f.key]
                    const v = cell?.value
                    const ev = cell?.evidenceId ? quotes.get(cell.evidenceId) : undefined
                    const on = picked?.paperId === a.paperId && picked.field === f.key
                    return (
                      <td key={f.key} className={clsx('px-3 py-3 text-[13px] leading-6 text-ink', on && 'bg-brand-soft')}>
                        {!v ? <span className="inline-block rounded-md border border-dashed border-line-strong px-2 py-0.5 text-[11px] leading-5 text-ink-faint">Not reported</span> : (
                          <button type="button" aria-pressed={on} aria-label={`${v} (${ev ? 'show source quote' : 'show extracted detail'})`}
                            onClick={() => setPicked(on ? null : { paperId: a.paperId, field: f.key })}
                            className={clsx('group/cell -mx-1.5 flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-brand-soft focus-visible:bg-brand-soft', on && 'ring-2 ring-brand/50')}>
                            <span className="min-w-0 flex-1">
                              <span className="line-clamp-6 block">{v}</span>
                              {ev && (
                                <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                  {ev.location && <span className="inline-flex items-center gap-1 rounded bg-brand-soft px-1.5 py-0.5 font-mono text-[0.68rem] text-brand"><FileText aria-hidden size={11} />{ev.location}</span>}
                                  {ev.verification === 'verified' && <span className="rounded bg-ok-bg px-1.5 py-0.5 font-mono text-[0.68rem] text-ok">Verified</span>}
                                </span>
                              )}
                            </span>
                            <Quote aria-hidden size={14} className={clsx('mt-1 shrink-0 transition-colors', ev?.verification === 'verified' ? 'text-ok' : ev?.verification === 'rejected' ? 'text-bad' : 'text-ink-faint group-hover/cell:text-brand')} />
                          </button>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {panel && <div className={clsx('mt-3 min-w-0', wide && 'xl:sticky xl:top-0 xl:mt-0 xl:w-80 xl:shrink-0')}>{panel}</div>}
      </div>
      {onNext && (hasGaps
        ? <NextStep label={<>Go to Gaps <ArrowRight aria-hidden size={15} /></>} onClick={onNext} />
        : <NextStep label="Find gaps" onClick={allRows.length === 0 || thinking ? undefined : onNext}
          missing={allRows.length === 0 ? 'Compare at least one paper before looking for gaps.' : thinking ? 'Wait for the current step to finish.' : undefined} />)}
    </>
  )
}

/** The source quote behind a matrix cell, with the user's own check of it. */
function EvidencePanel({ evidence, value, paper, field, onClose }: { evidence?: Evidence; value: string; paper: Paper; field: MatrixFieldKey; onClose: () => void }) {
  const { bundle, refresh } = useProject()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null)
  const set = async (status: 'verified' | 'rejected' | 'unchecked') => {
    if (!evidence) return
    setBusy(true)
    setFeedback(null)
    try { await verifyEvidence(bundle!.project.id, evidence.id, status); await refresh(); setFeedback({ error: false, text: 'Quote review saved.' }) }
    catch (e) { setFeedback({ error: true, text: describeError(e) }) } finally { setBusy(false) }
  }
  const label = FIELDS.find((f) => f.key === field)?.label
  return (
    <aside aria-label="Source quote" className="card-in rounded-2xl border border-brand/30 bg-surface p-4 shadow-pop">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className={SECTION}>Source quote · {label}</p>
          <div className="mt-2 rounded-lg border border-brand/20 bg-brand-soft px-3 py-2">
            <p className="font-mono text-[0.65rem] uppercase tracking-[0.08em] text-ink-faint">Paper in focus</p>
            <p className="mt-0.5 text-sm font-semibold leading-snug text-ink">{paper.title}</p>
            <p className="text-xs text-ink-soft">{authorsShort(paper.authors)}, {paper.year}</p>
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close quote" className="inline-flex size-8 items-center justify-center rounded-full text-ink-faint hover:bg-sunken hover:text-ink">
          <X aria-hidden size={15} />
        </button>
      </div>
      <p className="mt-3 text-sm text-ink">{value}</p>
      {!evidence ? <p className="mt-3 text-sm text-warn">No source quote is attached to this value. Check the original paper before relying on it.</p> : <>
      <p className="mt-3 font-mono text-[0.65rem] uppercase tracking-[0.08em] text-ink-faint">Exact quote from the paper</p>
      <blockquote className="mt-1 rounded-lg border border-line border-l-[3px] border-l-brand bg-canvas px-3 py-2.5 font-serif text-sm italic leading-relaxed text-ink">“{evidence.quote}”</blockquote>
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
      </>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={clsx('mt-3 text-sm', feedback.error ? 'text-bad' : 'text-ok')}>{feedback.text}</p>}
    </aside>
  )
}

function SummaryTile({ label, value, bar, tone = 'brand' }: { label: string; value: string | number; bar?: number; tone?: 'brand' | 'ok' }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface px-3.5 py-3">
      <p className="truncate text-xs text-ink-soft"><span className={clsx('font-display text-xl leading-none', tone === 'ok' ? 'text-ok' : 'text-brand')}>{value}</span>{' '}<span>{label}</span></p>
      {bar !== undefined && (
        <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken">
          <div className="h-full rounded-full" style={{ width: `${bar}%`, background: tone === 'ok' ? '#14a38b' : '#5b5bd6' }} />
        </div>
      )}
    </div>
  )
}
