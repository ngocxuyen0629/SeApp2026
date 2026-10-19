import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { BookOpen, Columns3, Download, Pencil, Quote, Table2 } from 'lucide-react'
import { useBundle } from '@/store/project'
import type { Evidence, MatrixCell, MatrixFieldKey, Paper } from '@/types'
import { FIELDS, authorsShort, fieldLabel } from '@/lib/labels'
import { Button, EmptyState, PageHeader } from '@/components/ui'
import { LevelBadge, VerificationBadge } from '@/components/badges'
import { Drawer } from '@/components/Drawer'

const DEFAULT_COLUMNS: MatrixFieldKey[] = ['context', 'sample', 'methodology', 'metrics', 'findings', 'limitations']

export function MatrixPage() {
  const b = useBundle()
  const [columns, setColumns] = useState<MatrixFieldKey[]>(DEFAULT_COLUMNS)
  const [open, setOpen] = useState<{ paper: Paper; field: MatrixFieldKey } | null>(null)

  const rows = useMemo(() => b.papers
    .filter((p) => p.selection === 'selected')
    .sort((x, y) => y.relevance - x.relevance)
    .map((p) => ({ paper: p, cells: b.analyses.find((a) => a.paperId === p.id)?.cells })), [b.papers, b.analyses])

  const shown = FIELDS.filter((f) => columns.includes(f.key))
  const analysed = rows.filter((r) => r.cells).length
  const toggle = (k: MatrixFieldKey) => setColumns((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]))

  const openCell = open && b.analyses.find((a) => a.paperId === open.paper.id)?.cells[open.field]
  const openEvidence = openCell?.evidenceId ? b.evidence.find((e) => e.id === openCell.evidenceId) : undefined

  if (rows.length === 0) {
    return (
      <div className="max-w-5xl">
        <PageHeader eyebrow="Step 4 · Understand" title="Literature matrix" />
        <EmptyState icon={Table2} title="No papers to compare yet"
          action={<Link to="../papers" relative="path">Select papers</Link>}>
          The matrix fills in as you select papers and the AI analyses them.
        </EmptyState>
      </div>
    )
  }

  return (
    <div>
      <PageHeader eyebrow="Step 4 · Understand" title="Literature matrix"
        actions={<>
          <ColumnPicker columns={columns} onToggle={toggle} onReset={() => setColumns(DEFAULT_COLUMNS)} />
          <Button icon={Download} onClick={() => downloadCsv(rows, b.project.title)}>Export CSV</Button>
        </>}>
        {analysed} of {rows.length} selected papers analysed. Select a cell to see the quote behind it.
      </PageHeader>

      <ul className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-soft" aria-label="Legend">
        <li className="flex items-center gap-1"><Quote aria-hidden size={12} className="text-src-paper" /> Backed by a quote</li>
        <li className="flex items-center gap-1"><Pencil aria-hidden size={12} className="text-info" /> Edited by you</li>
        <li className="flex items-center gap-1"><span className="italic text-ink-faint">Not reported</span> = the paper does not say</li>
      </ul>

      {shown.length === 0 ? (
        <EmptyState icon={Columns3} title="All columns are hidden"
          action={<Button size="sm" onClick={() => setColumns(DEFAULT_COLUMNS)}>Show default columns</Button>} />
      ) : (
        <div className="max-h-[calc(100vh-15rem)] overflow-auto rounded-lg border border-line bg-surface" tabIndex={0} role="region" aria-label="Literature matrix, scrollable">
          <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
            <caption className="sr-only">Selected papers compared across {shown.length} fields</caption>
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 top-0 z-20 w-40 min-w-40 sm:w-72 sm:min-w-72 border-b border-r border-line bg-sunken px-3 py-2.5 text-left text-xs font-semibold">Paper</th>
                {shown.map((f) => (
                  <th key={f.key} scope="col" title={f.hint}
                    className="sticky top-0 z-10 w-60 min-w-60 border-b border-line bg-sunken px-3 py-2.5 text-left text-xs font-semibold">{f.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ paper, cells }) => (
                <tr key={paper.id} className="group">
                  <th scope="row" className="sticky left-0 z-10 border-b border-r border-line bg-surface px-3 py-3 text-left align-top font-normal group-hover:bg-canvas">
                    <Link to={`../papers/${paper.id}`} relative="path" className="line-clamp-3 font-medium leading-snug text-ink no-underline hover:text-link hover:underline">{paper.title}</Link>
                    <p className="mt-1 text-xs text-ink-faint">{authorsShort(paper.authors)} · <span className="tabular">{paper.year}</span></p>
                    <div className="mt-1.5"><LevelBadge level={paper.level} short /></div>
                  </th>
                  {cells ? shown.map((f) => (
                    <td key={f.key} className="border-b border-line p-0 align-top group-hover:bg-canvas">
                      <CellButton cell={cells[f.key]} label={`${f.label} for ${paper.title}`} onOpen={() => setOpen({ paper, field: f.key })} />
                    </td>
                  )) : (
                    <td colSpan={shown.length} className="border-b border-line px-3 py-3 align-top text-sm text-ink-soft group-hover:bg-canvas">
                      Not analysed yet — {paper.level === 'metadata_only' ? 'only metadata is available.' : 'analysis has not run.'}{' '}
                      <Link to={`../papers/${paper.id}`} relative="path">Open paper</Link>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Drawer open={!!open} onClose={() => setOpen(null)} title={open ? fieldLabel(open.field) : ''}
        subtitle={open?.paper.title}
        footer={open && (
          <Link to={`../papers/${open.paper.id}`} relative="path"
            className="inline-flex h-10 items-center gap-1.5 rounded-md bg-brand px-4 text-sm font-medium text-white no-underline hover:bg-brand-hover">
            <BookOpen aria-hidden size={16} /> Open in reader
          </Link>
        )}>
        {openCell && open && <CellDetail cell={openCell} evidence={openEvidence} paper={open.paper} />}
      </Drawer>
    </div>
  )
}

function CellButton({ cell, label, onOpen }: { cell: MatrixCell; label: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-label={`${label}: ${cell.value ?? 'not reported'}`}
      className="block h-full w-full px-3 py-3 text-left transition-colors duration-150 hover:bg-brand-soft focus-visible:bg-brand-soft">
      {cell.value !== null
        ? <span className="line-clamp-4 leading-snug">{cell.value}</span>
        : <span className="italic text-ink-faint">Not reported</span>}
      {(cell.evidenceId || cell.origin === 'user_edited') && (
        <span aria-hidden className="mt-1.5 flex gap-1.5">
          {cell.evidenceId && <Quote size={12} className="text-src-paper" />}
          {cell.origin === 'user_edited' && <Pencil size={12} className="text-info" />}
        </span>
      )}
    </button>
  )
}

function CellDetail({ cell, evidence, paper }: { cell: MatrixCell; evidence?: Evidence; paper: Paper }) {
  return (
    <div className="space-y-5">
      <section>
        <h3 className="eyebrow !font-sans">Value</h3>
        {cell.value !== null
          ? <p className="mt-1 leading-relaxed">{cell.value}</p>
          : <p className="mt-1 italic text-ink-soft">The {paper.level === 'full_text' ? 'paper' : 'available text'} does not report this.</p>}
        {cell.origin === 'user_edited' && <p className="mt-1 text-xs text-info">You edited this value. Revert it from the reader.</p>}
      </section>
      <section>
        <h3 className="eyebrow !font-sans">Supporting quote</h3>
        {evidence ? (
          <figure className="mt-2 rounded-md border-l-4 border-brand bg-brand-soft px-3 py-2">
            <blockquote className="font-serif text-[1.0625rem] leading-relaxed">“{evidence.quote}”</blockquote>
            <figcaption className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
              {evidence.location ?? 'Location not given by the source'} <VerificationBadge status={evidence.verification} />
            </figcaption>
          </figure>
        ) : (
          <p className="mt-1 text-sm text-ink-soft">
            No quote is attached. {cell.value !== null && 'Check the value against the paper before relying on it.'}
          </p>
        )}
      </section>
      <section>
        <h3 className="eyebrow !font-sans">Based on</h3>
        <div className="mt-1"><LevelBadge level={paper.level} /></div>
      </section>
    </div>
  )
}

function ColumnPicker({ columns, onToggle, onReset }: {
  columns: MatrixFieldKey[]; onToggle: (k: MatrixFieldKey) => void; onReset: () => void
}) {
  return (
    <details className="relative [&[open]>summary]:bg-sunken">
      <summary className="inline-flex h-10 list-none items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3.5 text-sm font-medium hover:bg-sunken [&::-webkit-details-marker]:hidden">
        <Columns3 aria-hidden size={16} /> Columns <span className="tabular text-ink-faint">{columns.length}/{FIELDS.length}</span>
      </summary>
      <fieldset className="absolute left-0 z-30 sm:left-auto sm:right-0 mt-1 w-64 rounded-lg border border-line bg-surface p-2 shadow-pop">
        <legend className="sr-only">Visible columns</legend>
        {FIELDS.map((f) => (
          <label key={f.key} className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm hover:bg-sunken">
            <input type="checkbox" checked={columns.includes(f.key)} onChange={() => onToggle(f.key)} className="size-4 accent-brand" />
            {f.label}
          </label>
        ))}
        <button type="button" onClick={onReset} className={clsx('mt-1 w-full rounded-md px-2 py-2 text-left text-sm text-link hover:bg-sunken')}>
          Reset to default
        </button>
      </fieldset>
    </details>
  )
}

function downloadCsv(rows: { paper: Paper; cells?: Record<MatrixFieldKey, MatrixCell> }[], title: string) {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`
  const header = ['Title', 'Authors', 'Year', 'Text available', ...FIELDS.map((f) => f.label)]
  const lines = rows.map(({ paper, cells }) => [
    paper.title, paper.authors.join('; '), String(paper.year), paper.level,
    ...FIELDS.map((f) => (cells ? cells[f.key].value ?? 'Not reported' : 'Not analysed')),
  ].map(esc).join(','))
  const blob = new Blob(['﻿' + [header.map(esc).join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${title.replace(/[^\w]+/g, '-').toLowerCase()}-matrix.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}
