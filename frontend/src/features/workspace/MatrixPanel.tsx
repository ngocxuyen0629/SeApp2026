import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { ArrowRight, CheckCircle2, FileUp, Quote, X } from 'lucide-react'
import { analyzePaper, describeError, uploadPaperPdf } from '@/api/client'
import { demoEnabled } from '@/api/demo'
import { DEFAULT_MATRIX_FIELDS, FIELDS, authorsShort } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { Evidence, MatrixFieldKey, Paper } from '@/types'
import { AgentText } from './AgentText'
import { EvidenceSourceLink } from './EvidenceCitation'
import { NextStep } from './GapsPanel'
import { CitationGraphButton, PaperCitationGraph, type CitationRoot } from './PaperCitationGraph'
import { AskButton, BusyNotice, RankBadge, SECTION, Toolbar, byRank } from './shared'

interface Picked { paperId: string; field: MatrixFieldKey; evidenceId: string; trigger: HTMLButtonElement }
interface CellQuote { evidence: Evidence; label?: string; url?: string | null }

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

export function MatrixPanel({ onAsk, onNext, compact = false }: {
  onAsk: (text: string) => void
  /** The hand-off to Gaps: runs the gap search ('Show research gaps') when no gaps exist yet, otherwise only opens Gaps. */
  onNext?: () => void
  compact?: boolean
}) {
  const { bundle, thinking, refresh } = useProject()
  const b = bundle!
  const compareReasonId = useId()
  const findingsId = useId()
  const quoteId = useId()
  const [picked, setPicked] = useState<Picked | null>(null)
  const [graphPaper, setGraphPaper] = useState<CitationRoot | null>(null)
  const closeQuote = useCallback(() => setPicked(null), [])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [tableProject, setTableProject] = useState<string>()
  const projectId = b.project.id
  const readTables = tableProject === projectId
  const pdfInput = useRef<HTMLInputElement>(null)
  const pdfTarget = useRef<Paper>(null)
  const [attaching, setAttaching] = useState(false)
  const [pdfStatus, setPdfStatus] = useState<{ projectId: string; text: string; error?: boolean }>()
  const busy = thinking || attaching

  const attachPdf = async (paper: Paper, file: File) => {
    setAttaching(true)
    setPdfStatus({ projectId, text: `Saving PDF for “${paper.title}”…` })
    let saved = false
    try {
      await uploadPaperPdf(projectId, file, undefined, paper.id)
      saved = true
      setPdfStatus({ projectId, text: `Analyzing “${paper.title}” from the attached PDF…` })
      const analysis = await analyzePaper(projectId, paper.id, readTables)
      await refresh()
      setPdfStatus({ projectId, text: analysis.analysisScope === 'FULL_TEXT'
        ? `Updated “${paper.title}” using the full text.`
        : `PDF saved for “${paper.title}”, but no full-text analysis was available.` })
    } catch (error) {
      setPdfStatus({ projectId, error: true, text: `${saved ? 'PDF saved. ' : ''}${describeError(error)}` })
    } finally {
      setAttaching(false)
    }
  }
  const [chosen, setChosen] = useState(() => ({ projectId, columns: savedColumns(projectId) }))
  const columns = chosen.projectId === projectId ? chosen.columns : savedColumns(projectId)
  const setColumns = (next: (v: MatrixFieldKey[]) => MatrixFieldKey[]) => {
    const value = next(columns)
    saveColumns(projectId, value)
    setChosen({ projectId, columns: value })
  }
  const fields = FIELDS.filter((f) => columns.includes(f.key))
  const quotes = new Map(b.evidence.map((e) => [e.id, e]))
  const comparison = b.comparison
  const references = new Map(comparison?.evidenceReferences?.map((reference) => [reference.evidenceId, reference]))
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

  const canCompare = includedTotal > 0
  const compareLabel = canCompare && includedDone === includedTotal ? 'Compare again' : 'Compare included papers'
  const emptyCells = (
    <details className="mt-2 text-xs text-ink-soft">
      <summary className="inline-block cursor-pointer rounded font-medium text-brand">About empty cells</summary>
      <p className="mt-1">{reported} of {cells.length} fields extracted. The table shows extracted values with a source quote.</p>
    </details>
  )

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
        <AskButton busy={busy} disabled={!canCompare} describedBy={canCompare ? undefined : compareReasonId} onClick={() => onAsk(readTables ? 'Compare methods with PDF tables' : 'Compare methods')}>{compareLabel}</AskButton>
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-left text-xs text-ink-soft">
          <input type="checkbox" checked={readTables} disabled={busy || !canCompare} onChange={(e) => setTableProject(e.target.checked ? projectId : undefined)} className="accent-brand" />
          Read PDF tables for benchmark comparison (slower)
        </label>
        {!canCompare && <p id={compareReasonId} className="text-xs text-ink-soft">Include papers on the Papers tab first.</p>}
      </div>}>
        <p className="flex items-center gap-1.5 text-sm text-ink-soft"><Quote aria-hidden size={14} className="shrink-0 text-brand" />Pick a value to see the quote behind it.</p>
      </Toolbar>
      <input ref={pdfInput} hidden type="file" aria-label="PDF to attach" accept=".pdf,application/pdf" onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        const target = pdfTarget.current
        pdfTarget.current = null
        if (file && target && !busy) void attachPdf(target, file)
      }} />
      {pdfStatus?.projectId === projectId && <p role={pdfStatus.error ? 'alert' : 'status'}
        className={clsx('mb-3 text-sm', pdfStatus.error ? 'text-bad' : 'text-ink-soft')}>{pdfStatus.text}</p>}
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

      <div role="region" aria-label="Scrollable research matrix" tabIndex={0} className="card-in max-h-[70vh] min-w-0 overflow-auto rounded-2xl bg-surface shadow-[var(--shadow-card)] focus-visible:outline-2 focus-visible:outline-brand">
          <table className="w-max min-w-full border-collapse text-left text-sm">
            <caption className="sr-only">Papers compared across research fields, with citations when supported by the source.</caption>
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
                     {a.scope && <span className="mt-1 block text-xs font-medium text-ink-soft">
                       {{ FULL_TEXT: 'Full text', ABSTRACT: 'Abstract only', METADATA: 'Metadata only' }[a.scope]}
                     </span>}
                     {a.scope === 'ABSTRACT' && !demoEnabled() && <button type="button" disabled={busy}
                       aria-label={`Add PDF to ${paper.title}`}
                       className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-xs font-medium text-brand hover:underline disabled:opacity-50"
                       onClick={() => { pdfTarget.current = paper; pdfInput.current?.click() }}>
                       <FileUp aria-hidden size={14} />Add PDF
                     </button>}
                    {paper.doi && <span className="mt-1 block truncate font-mono text-[0.68rem] font-normal text-ink-faint">DOI: {paper.doi}</span>}
                    <CitationGraphButton paper={{ id: paper.id, title: paper.title, year: paper.year || null,
                      citationCount: paper.citationsKnown === false ? null : paper.citations }} onOpen={setGraphPaper} />
                  </th>
                  {fields.map((f) => {
                    const cell = a.cells[f.key]
                    const v = cell?.value
                    const ev = cell?.evidenceId ? quotes.get(cell.evidenceId) : undefined
                    const evidenceIds = new Set([cell?.evidenceId, ...(cell?.evidenceIds ?? [])])
                    const citations = [...evidenceIds].flatMap((id) => {
                      const evidence = id ? quotes.get(id) : undefined
                      if (!evidence) return []
                      const reference = references.get(evidence.id)
                      return [{ evidence, label: reference ? `[${reference.label}]` : undefined, url: reference?.url }]
                    })
                    const empty = v ? 'No source quote' : a.scope === 'ABSTRACT' ? 'Not found in abstract' : 'Not reported'
                    const opened = picked?.paperId === a.paperId && picked.field === f.key ? picked : undefined
                    const selected = citations.find(({ evidence }) => evidence.id === opened?.evidenceId) ?? citations[0]
                    const openQuote = (trigger: HTMLButtonElement, evidenceId: string) => {
                      if (opened?.trigger === trigger) closeQuote()
                      else setPicked({ paperId: a.paperId, field: f.key, evidenceId, trigger })
                    }
                    return (
                      <td key={f.key} className={clsx('px-3 py-3 text-[13px] leading-6 text-ink motion-safe:transition-colors', opened && 'bg-brand-soft')}
                        onKeyDown={(event) => {
                          if (!opened || event.key !== 'Escape') return
                          event.preventDefault()
                          opened.trigger.focus({ preventScroll: true })
                          closeQuote()
                        }}
                        onBlur={(event) => {
                          if (opened && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closeQuote()
                        }}>
                        {!v || !ev ? <span className="inline-block rounded-md border border-dashed border-line-strong px-2 py-0.5 text-[11px] leading-5 text-ink-faint">{empty}</span> : (
                          <button type="button" aria-expanded={!!opened} aria-controls={opened ? quoteId : undefined} aria-label={`${v} (show source quote)`}
                            onClick={(event) => openQuote(event.currentTarget, ev.id)}
                            className="group/cell -mx-1.5 flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand">
                            <span className="line-clamp-6 block min-w-0 flex-1">{v}</span>
                            <Quote aria-hidden size={14} className={clsx('mt-1 shrink-0', ev.verification === 'verified' ? 'text-ok' : ev.verification === 'rejected' ? 'text-bad' : 'text-ink-faint group-hover/cell:text-brand')} />
                          </button>
                        )}
                        {v && ev && citations.some(({ label }) => label) && <div className="mt-1 flex flex-wrap gap-1.5">
                          {citations.map(({ evidence, label }) => label && <button key={evidence.id} type="button" className="evidence-citation"
                            aria-expanded={opened?.evidenceId === evidence.id} aria-controls={opened ? quoteId : undefined}
                            onClick={(event) => openQuote(event.currentTarget, evidence.id)}>{label}</button>)}
                        </div>}
                        {opened && v && ev && selected && <CellQuotePopover id={quoteId} cellQuote={selected} citations={citations} paper={paper} field={f.label}
                          value={v} trigger={opened.trigger} onClose={closeQuote}
                          onSelect={(evidenceId) => setPicked({ ...opened, evidenceId })} />}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
      </div>
      <PaperCitationGraph key={projectId} projectId={projectId} paper={graphPaper} onClose={() => setGraphPaper(null)} />
      {comparison?.keyFindings && <section aria-labelledby={findingsId} className="comparison-summary mt-4 min-w-0 rounded-2xl bg-surface p-4 shadow-[var(--shadow-card)]">
        <h2 id={findingsId} className="font-sans text-lg font-semibold text-ink">Comparison summary</h2>
        <p className="mb-2 text-xs text-ink-soft">From the last saved comparison.</p>
        <AgentText text={`${comparison.keyFindings}\n\n${comparison.evidenceReferences.map(({ label }) => `[${label}]: #report-evidence-${label}`).join('\n')}`}
          evidenceReferences={comparison.evidenceReferences} />
      </section>}
      {onNext && (hasGaps
        ? <NextStep label={<>Go to Gaps <ArrowRight aria-hidden size={15} /></>} onClick={onNext} />
        : <NextStep label="Find gaps" onClick={allRows.length === 0 || thinking ? undefined : onNext}
          missing={allRows.length === 0 ? 'Compare at least one paper before looking for gaps.' : thinking ? 'Wait for the current step to finish.' : undefined} />)}
    </>
  )
}

function positionCellQuote(cell: HTMLElement, card: HTMLElement) {
  const anchor = cell.getBoundingClientRect()
  const { clientWidth: width, clientHeight: height } = document.documentElement
  const gap = 8
  const right = anchor.right + gap
  const left = anchor.left - card.offsetWidth - gap
  const fitsRight = right + card.offsetWidth <= width - gap
  const fitsLeft = left >= gap
  const above = Math.max(gap, anchor.top - gap)
  const below = Math.min(height - gap, anchor.bottom + gap)
  const openAbove = above > height - below
  const beside = fitsRight || fitsLeft
  card.style.maxHeight = `${Math.max(0, (beside ? height - gap : openAbove ? above : height - below) - gap)}px`
  const top = beside ? anchor.top : openAbove ? above - card.offsetHeight : below
  const x = fitsRight ? right : fitsLeft ? left : anchor.left
  card.style.top = `${Math.max(gap, Math.min(top, height - card.offsetHeight - gap))}px`
  card.style.left = `${Math.max(gap, Math.min(x, width - card.offsetWidth - gap))}px`
}

function CellQuotePopover({ id, cellQuote, citations, value, paper, field, trigger, onClose, onSelect }: {
  id: string; cellQuote: CellQuote; citations: CellQuote[]; value: string; paper: Paper; field: string
  trigger: HTMLButtonElement; onClose: () => void; onSelect: (id: string) => void
}) {
  const { evidence } = cellQuote
  const panel = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    const card = panel.current
    const cell = card?.parentElement
    if (!card || !cell) return
    card.showPopover?.()
    const position = (event?: Event) => {
      if (event?.target !== card) positionCellQuote(cell, card)
    }
    position()
    card.focus({ preventScroll: true })
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !cell.contains(event.target)) onClose()
    }
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => position()) : undefined
    resize?.observe(card)
    resize?.observe(cell)
    const visibility = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) onClose()
    }) : undefined
    visibility?.observe(cell)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    document.addEventListener('pointerdown', dismissOutside)
    return () => {
      resize?.disconnect()
      visibility?.disconnect()
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', dismissOutside)
      card.hidePopover?.()
    }
  }, [onClose])

  function dismiss() {
    trigger.focus({ preventScroll: true })
    onClose()
  }

  return (
    <aside ref={panel} id={id} popover="manual" tabIndex={-1} aria-label="Source quote" className="evidence-citation-card matrix-quote-card font-sans">
      <header className="flex items-start gap-3 px-4 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-sans text-base leading-snug font-semibold tracking-normal text-ink">{field}</h3>
          <p className="mt-1 text-xs leading-snug text-ink-soft">{paper.title}</p>
        </div>
        <button type="button" onClick={dismiss} aria-label="Close quote" className="-mt-1 -mr-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-soft hover:bg-sunken hover:text-ink">
          <X aria-hidden size={16} />
        </button>
      </header>
      <div className="px-4 pb-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="text-xs font-semibold text-ink-soft">Source excerpt</p>
          {citations.length > 1 && <div role="group" aria-label="Source excerpts" className="flex flex-wrap gap-0.5">
            {citations.map(({ evidence: item, label }, index) => <button key={item.id} type="button"
              aria-pressed={evidence.id === item.id} onClick={() => onSelect(item.id)}
              className="min-h-7 rounded-md px-2 text-xs font-semibold text-ink-soft hover:bg-canvas aria-pressed:bg-brand-soft aria-pressed:text-brand-hover">{label ?? `Quote ${index + 1}`}</button>)}
          </div>}
        </div>
        <div key={evidence.id} className="matrix-quote-excerpt">
          {evidence.claim && <p className="mb-2 text-sm text-ink-soft"><strong>Supports:</strong> {evidence.claim}</p>}
          <blockquote className="rounded-lg bg-canvas px-3 py-2.5 text-base leading-relaxed text-ink sm:text-sm"><q>{evidence.quote}</q></blockquote>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs leading-relaxed">
            <span>{evidence.location ? `Location: ${evidence.location}` : 'No location was reported for this quote.'}</span>
            <EvidenceSourceLink source={evidence.sourceUrl || cellQuote.url || paper.url} sectionUrl={evidence.sectionUrl} location={evidence.location}
              className="font-medium text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand" />
          </div>
        </div>
        <details className="mt-2 text-xs text-ink-soft">
          <summary className="w-fit leading-6 hover:text-ink">Full cell text</summary>
          <p className="mt-1 text-sm leading-relaxed text-ink">{value}</p>
        </details>
      </div>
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
