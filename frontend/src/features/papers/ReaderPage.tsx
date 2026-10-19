import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import clsx from 'clsx'
import {
  ArrowLeft, Check, ChevronLeft, ChevronRight, ExternalLink, FileText, Info, Pencil, Quote, RotateCcw, Sparkles, TriangleAlert,
} from 'lucide-react'
import { useBundle, useProject } from '@/store/project'
import { useToast } from '@/components/Toast'
import type { Evidence, MatrixCell, MatrixFieldKey, Paper } from '@/types'
import { FIELDS, LEVEL, formatDateTime } from '@/lib/labels'
import { Badge, Button, EmptyState, IconButton } from '@/components/ui'
import { LevelBadge, ReadBadge, VerificationBadge } from '@/components/badges'

export function ReaderPage() {
  const { paperId = '' } = useParams()
  const b = useBundle()
  const { updatePaper } = useProject()
  const navigate = useNavigate()
  const notify = useToast()

  const paper = b.papers.find((p) => p.id === paperId)
  const analysis = b.analyses.find((a) => a.paperId === paperId)
  const passages = useMemo(() => b.evidence.filter((e) => e.paperId === paperId), [b.evidence, paperId])

  // Reading queue: selected papers in relevance order, so "next" matches the screening list.
  const queue = useMemo(() => b.papers.filter((p) => p.selection === 'selected').sort((x, y) => y.relevance - x.relevance), [b.papers])
  const idx = queue.findIndex((p) => p.id === paperId)
  const prev = idx > 0 ? queue[idx - 1] : undefined
  const next = idx >= 0 && idx < queue.length - 1 ? queue[idx + 1] : undefined

  const [activeEvidence, setActiveEvidence] = useState<string | null>(null)
  const [hoverEvidence, setHoverEvidence] = useState<string | null>(null)
  const [mobilePane, setMobilePane] = useState<'source' | 'extraction'>('extraction')

  useEffect(() => { setActiveEvidence(null); setMobilePane('extraction') }, [paperId])

  // Opening an unread selected paper starts reading it.
  useEffect(() => {
    if (paper?.selection === 'selected' && paper.readStatus === 'unread') updatePaper(paper.id, { readStatus: 'reading' })
  }, [paper, updatePaper])

  // [ and ] move through the reading queue unless the user is typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '[' && prev) navigate(`../${prev.id}`, { relative: 'path' })
      if (e.key === ']' && next) navigate(`../${next.id}`, { relative: 'path' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prev, next, navigate])

  if (!paper) {
    return (
      <EmptyState icon={FileText} title="Paper not found" action={<Link to=".." relative="path">Back to papers</Link>}>
        This paper is not part of the project.
      </EmptyState>
    )
  }

  const showEvidence = (id: string) => {
    setActiveEvidence(id)
    setMobilePane('source')
    requestAnimationFrame(() => document.getElementById(`ev-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
  }

  const finish = () => {
    updatePaper(paper.id, { readStatus: 'read' })
    notify(next ? 'Marked as read. Opening the next paper.' : 'Marked as read. That was the last paper in your list.', {
      label: 'Undo', run: () => updatePaper(paper.id, { readStatus: 'reading' }),
    })
    if (next) navigate(`../${next.id}`, { relative: 'path' })
  }

  return (
    <div className="mx-auto max-w-[90rem]">
      {/* Toolbar: way back, position in queue, and the main action. */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Link to=".." relative="path" className="inline-flex h-10 items-center gap-1 rounded-md pr-2 text-sm font-medium text-ink-soft no-underline hover:text-ink">
          <ArrowLeft aria-hidden size={16} /> Papers
        </Link>
        {idx >= 0 && (
          <div className="ml-auto flex items-center gap-1">
            <IconButton label={prev ? `Previous paper: ${prev.title} ([)` : 'No previous paper'} icon={ChevronLeft} disabled={!prev}
              onClick={() => prev && navigate(`../${prev.id}`, { relative: 'path' })} />
            <span className="tabular min-w-16 text-center text-sm text-ink-soft">{idx + 1} of {queue.length}</span>
            <IconButton label={next ? `Next paper: ${next.title} (])` : 'No next paper'} icon={ChevronRight} disabled={!next}
              onClick={() => next && navigate(`../${next.id}`, { relative: 'path' })} />
            {paper.readStatus !== 'read'
              ? <Button variant="primary" icon={Check} onClick={finish} className="ml-2">{next ? 'Mark read & next' : 'Mark as read'}</Button>
              : <span className="ml-2"><ReadBadge status="read" /></span>}
          </div>
        )}
      </div>

      <header className="mb-5 max-w-4xl">
        <div className="mb-2 flex flex-wrap gap-1.5">
          <LevelBadge level={paper.level} />
          {paper.selection !== 'selected' && <Badge tone="neutral">{paper.selection === 'excluded' ? 'Excluded' : 'Not selected yet'}</Badge>}
        </div>
        <h1 className="text-balance">{paper.title}</h1>
        <p className="mt-1 text-sm text-ink-soft">
          {paper.authors.join(', ')} · <span className="tabular">{paper.year}</span> · <span className="italic">{paper.venue}</span>
          {' · '}
          <a href={paper.doi ? `https://doi.org/${paper.doi}` : paper.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5">
            {paper.doi ? `DOI ${paper.doi}` : 'Source'} <ExternalLink aria-hidden size={12} /><span className="sr-only">(opens in new tab)</span>
          </a>
        </p>
      </header>

      <div role="group" aria-label="Pane" className="mb-4 inline-flex rounded-md border border-line-strong bg-surface p-0.5 lg:hidden">
        {(['extraction', 'source'] as const).map((p) => (
          <button key={p} type="button" aria-pressed={mobilePane === p} onClick={() => setMobilePane(p)}
            className={clsx('h-9 rounded-[5px] px-3 text-sm font-medium', mobilePane === p ? 'bg-brand text-white' : 'text-ink-soft')}>
            {p === 'extraction' ? 'AI extraction' : 'Source text'}
          </button>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <section aria-label="Source text" className={clsx(mobilePane !== 'source' && 'hidden lg:block')}>
          <div className="lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto lg:pr-1">
            <SourcePane paper={paper} passages={passages} active={activeEvidence} hovered={hoverEvidence} onHover={setHoverEvidence} />
          </div>
        </section>
        <section aria-label="AI extraction" className={clsx(mobilePane !== 'extraction' && 'hidden lg:block')}>
          {analysis
            ? <ExtractionPane paper={paper} cells={analysis.cells} extractedAt={analysis.extractedAt} passages={passages}
                activeEvidence={activeEvidence} hoverEvidence={hoverEvidence} onShowEvidence={showEvidence} />
            : <NotAnalysed paper={paper} />}
        </section>
      </div>

      {idx >= 0 && <p className="mt-8 hidden text-center text-xs text-ink-faint lg:block">
        Tip: press <kbd className="rounded border border-line-strong bg-surface px-1 font-mono">[</kbd> and <kbd className="rounded border border-line-strong bg-surface px-1 font-mono">]</kbd> to move between papers.
      </p>}
    </div>
  )
}

function SourcePane({ paper, passages, active, hovered, onHover }: {
  paper: Paper; passages: Evidence[]; active: string | null; hovered: string | null; onHover: (id: string | null) => void
}) {
  return (
    <div className="rounded-lg border border-line bg-surface">
      {paper.level !== 'full_text' && (
        <div className="flex gap-2 rounded-t-lg border-b border-warn/20 bg-warn-bg px-4 py-3 text-sm text-warn">
          <TriangleAlert aria-hidden size={16} className="mt-0.5 shrink-0" />
          <p><span className="font-semibold">{LEVEL[paper.level].label}.</span> {LEVEL[paper.level].note}</p>
        </div>
      )}
      <div className="px-5 py-4">
        <h2 className="eyebrow !font-sans">Abstract</h2>
        <p className="mt-2 font-serif text-[1.125rem] leading-relaxed">{paper.abstract}</p>
      </div>
      <div className="border-t border-line px-5 py-4">
        <h2 className="eyebrow !font-sans">Passages the AI cited <span className="tabular">({passages.length})</span></h2>
        {passages.length === 0 ? (
          <p className="mt-2 text-sm text-ink-soft">No passages have been extracted from this paper.</p>
        ) : (
          <ol className="mt-3 space-y-3">
            {passages.map((e) => (
              <li key={e.id} id={`ev-${e.id}`} onMouseEnter={() => onHover(e.id)} onMouseLeave={() => onHover(null)}
                className={clsx('scroll-mt-24 rounded-md border-l-4 px-3 py-2 transition-colors duration-300',
                  active === e.id ? 'border-brand bg-brand-soft' : hovered === e.id ? 'border-line-strong bg-sunken' : 'border-line bg-canvas')}>
                <blockquote className="font-serif text-[1.0625rem] leading-relaxed">“{e.quote}”</blockquote>
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
                  <span>{e.location ?? 'Location not given by the source'}</span>
                  <VerificationBadge status={e.verification} />
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

function ExtractionPane({ paper, cells, extractedAt, passages, activeEvidence, hoverEvidence, onShowEvidence }: {
  paper: Paper; cells: Record<MatrixFieldKey, MatrixCell>; extractedAt: string; passages: Evidence[]
  activeEvidence: string | null; hoverEvidence: string | null; onShowEvidence: (id: string) => void
}) {
  const reported = FIELDS.filter((f) => cells[f.key].value !== null).length
  const edited = FIELDS.filter((f) => cells[f.key].origin === 'user_edited').length
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-1.5"><Sparkles aria-hidden size={18} className="text-src-ai" /> AI extraction</h2>
        <p className="text-xs text-ink-faint">
          <span className="tabular">{reported}</span>/{FIELDS.length} fields reported
          {edited > 0 && <> · <span className="tabular">{edited}</span> edited by you</>}
          {' · '}<time dateTime={extractedAt}>{formatDateTime(extractedAt)}</time>
        </p>
      </div>
      <p className="mb-4 flex gap-2 rounded-md bg-sunken px-3 py-2 text-sm text-ink-soft">
        <Info aria-hidden size={16} className="mt-0.5 shrink-0" />
        Values come only from this paper’s text. An empty field means the paper does not report it — the AI never fills gaps with guesses.
      </p>
      <ul className="space-y-2.5">
        {FIELDS.map((f) => (
          <FieldCard key={f.key} paper={paper} field={f} cell={cells[f.key]}
            evidence={passages.find((e) => e.id === cells[f.key].evidenceId)}
            linked={!!cells[f.key].evidenceId && (cells[f.key].evidenceId === activeEvidence || cells[f.key].evidenceId === hoverEvidence)}
            onShowEvidence={onShowEvidence} />
        ))}
      </ul>
    </div>
  )
}

function FieldCard({ paper, field, cell, evidence, linked, onShowEvidence }: {
  paper: Paper; field: (typeof FIELDS)[number]; cell: MatrixCell; evidence?: Evidence; linked: boolean
  onShowEvidence: (id: string) => void
}) {
  const { editCell, revertCell } = useProject()
  const notify = useToast()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(cell.value ?? '')
  const input = useRef<HTMLTextAreaElement>(null)
  const editBtn = useRef<HTMLButtonElement>(null)
  const labelId = `f-${field.key}`

  useEffect(() => { if (editing) input.current?.focus() }, [editing])

  const close = () => { setEditing(false); requestAnimationFrame(() => editBtn.current?.focus()) }
  const save = () => {
    const v = draft.trim()
    if (v !== (cell.value ?? '')) {
      editCell(paper.id, field.key, v || null)
      // Undo restores the extracted value, so only offer it on the first edit.
      notify(`${field.label} updated`, cell.origin === 'extracted'
        ? { label: 'Undo', run: () => revertCell(paper.id, field.key) } : undefined)
    }
    close()
  }

  return (
    <li aria-labelledby={labelId}
      className={clsx('rounded-lg border bg-surface px-4 py-3 transition-colors duration-200',
        linked ? 'border-brand ring-1 ring-brand' : 'border-line')}>
      <div className="flex items-start gap-2">
        <h3 id={labelId} className="flex-1 font-sans text-sm font-semibold" title={field.hint}>{field.label}</h3>
        {cell.origin === 'user_edited' && <Badge tone="info" icon={Pencil}>Edited by you</Badge>}
        {!editing && (
          <button ref={editBtn} type="button" onClick={() => { setDraft(cell.value ?? ''); setEditing(true) }}
            className="-my-1 -mr-2 inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-ink-soft hover:bg-sunken hover:text-ink">
            <Pencil aria-hidden size={13} /> Edit<span className="sr-only"> {field.label}</span>
          </button>
        )}
      </div>

      {editing ? (
        <div className="mt-2">
          <textarea ref={input} value={draft} rows={3} aria-labelledby={labelId} aria-describedby={`${labelId}-help`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); close() }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save() }
            }}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm leading-relaxed" />
          <p id={`${labelId}-help`} className="mt-1 text-xs text-ink-faint">
            Leave empty to mark as not reported. Ctrl+Enter saves, Esc cancels.
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="primary" onClick={save}>Save</Button>
            <Button size="sm" variant="ghost" onClick={close}>Cancel</Button>
          </div>
        </div>
      ) : cell.value !== null ? (
        <p className="mt-1 text-[0.9375rem] leading-relaxed">{cell.value}</p>
      ) : (
        <p className="mt-1 text-sm italic text-ink-faint">
          Not reported in the {paper.level === 'full_text' ? 'paper' : 'available text'}
          {paper.level !== 'full_text' && ' — the full text may cover it'}
        </p>
      )}

      {!editing && (evidence || cell.origin === 'user_edited') && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          {evidence && (
            <button type="button" onClick={() => onShowEvidence(evidence.id)}
              className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-link hover:underline">
              <Quote aria-hidden size={12} /> Show quote{evidence.location ? ` · ${evidence.location}` : ''}
            </button>
          )}
          {cell.origin === 'user_edited' && (
            <button type="button" onClick={() => { revertCell(paper.id, field.key); notify(`${field.label} reverted to the AI value`) }}
              className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-ink-soft hover:text-ink hover:underline">
              <RotateCcw aria-hidden size={12} /> Revert to extracted
            </button>
          )}
        </div>
      )}
    </li>
  )
}

function NotAnalysed({ paper }: { paper: Paper }) {
  return (
    <EmptyState icon={Sparkles} title="Not analysed yet"
      action={<Button variant="primary" icon={Sparkles} disabled aria-describedby="analyse-note">Run AI analysis</Button>}>
      <p>{LEVEL[paper.level].note}</p>
      <p id="analyse-note" className="mt-2 text-xs text-ink-faint">
        {paper.level === 'metadata_only'
          ? 'Upload the PDF or add a full-text link first. (Demo: the AI service is not connected.)'
          : 'Demo: the AI service is not connected, so analysis cannot run here.'}
      </p>
    </EmptyState>
  )
}
