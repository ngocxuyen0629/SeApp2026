import { useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { BookOpen, ChevronsUpDown, Check, ChevronDown, Copy, Download, FileText, GraduationCap, Landmark, Pencil, Quote, X } from 'lucide-react'
import type { ProjectBundle } from '@/types'
import {
  OUTLINE_KINDS, buildOutline, chosenDirection, citablePapers, citeKey, readiness, toMarkdown,
  type CiteStyle, type OutlineKind,
} from '@/lib/outline'

const KIND_ICON = { paper: FileText, thesis: GraduationCap, grant: Landmark } as const
const card = 'rounded-xl border border-line bg-surface'

/**
 * Turns what the project already holds (chosen direction, verified gaps, included papers) into an editable outline
 * for a paper, a thesis proposal or a grant application. Nothing is invented: empty parts say what is missing.
 */
export function OutlineModal({ bundle, onClose }: { bundle: ProjectBundle; onClose: () => void }) {
  const [kind, setKind] = useState<OutlineKind>('paper')
  const [style, setStyle] = useState<CiteStyle>('ieee')
  const [deep, setDeep] = useState(true)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)

  const outline = useMemo(() => buildOutline(bundle, kind), [bundle, kind])
  const generated = useMemo(() => toMarkdown(outline, bundle, style, deep), [outline, bundle, style, deep])
  const markdown = draft ?? generated
  const papers = useMemo(() => citablePapers(bundle), [bundle])
  const ready = useMemo(() => readiness(bundle), [bundle])
  const direction = chosenDirection(bundle)
  const verified = bundle.evidence.filter((e) => e.verification === 'verified').length

  // Changing the template or options starts from a fresh outline
  useEffect(() => { setDraft(null) }, [kind, style, deep])
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); prev?.focus() }
  }, [onClose])

  const allClosed = closed.size === outline.sections.length
  const toggle = (id: string) => setClosed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const copy = async () => {
    try { await navigator.clipboard.writeText(markdown); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { /* clipboard blocked: the text stays in the editor */ }
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${bundle.project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'outline'}-${kind}.md`
    a.click()
    URL.revokeObjectURL(url)
  }
  const tone = ready.score >= 70 ? 'text-ok' : ready.score >= 40 ? 'text-warn' : 'text-bad'

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/50 p-3 sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="outline-title" tabIndex={-1}
        className="on-light flex max-h-full w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-line bg-surface text-ink shadow-pop outline-none">
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-5 py-4">
          <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand text-white"><BookOpen size={20} /></span>
          <div className="min-w-0 flex-1 basis-64">
            <h2 id="outline-title" className="font-display text-2xl leading-tight text-ink">Write an outline</h2>
            <p className="text-sm text-ink-soft">Built from your chosen direction, gaps and included papers. Edit it, then copy or download.</p>
          </div>
          <span className={clsx('inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium',
            ready.score >= 70 ? 'border-ok/30 bg-ok-bg text-ok' : 'border-warn/30 bg-warn-bg text-warn')}>
            <span aria-hidden className="size-1.5 rounded-full bg-current" />
            {ready.score >= 70 ? `Ready to write · ${ready.score}%` : `Needs more evidence · ${ready.score}%`}
          </span>
          <button type="button" onClick={onClose} aria-label="Close" className="inline-flex size-10 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sunken hover:text-ink">
            <X aria-hidden size={18} />
          </button>
        </header>

        <div className="shrink-0 space-y-3 border-b border-line bg-canvas px-5 py-3">
          <div role="tablist" aria-label="Document type" className="flex flex-wrap gap-1 rounded-lg border border-line bg-surface p-1">
            {OUTLINE_KINDS.map((k) => {
              const Icon = KIND_ICON[k.id]
              return (
                <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} title={k.hint} onClick={() => setKind(k.id)}
                  className={clsx('inline-flex h-9 min-w-0 flex-1 basis-48 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium transition-colors',
                    kind === k.id ? 'bg-brand text-white' : 'text-ink-soft hover:bg-sunken hover:text-ink')}>
                  <Icon aria-hidden size={15} /> <span className="truncate">{k.label}</span>
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <label className="flex items-center gap-2 text-ink-soft">Citations
              <select value={style} onChange={(e) => setStyle(e.target.value as CiteStyle)} className="h-9 rounded-lg border border-line bg-surface px-2.5 font-mono text-xs text-ink outline-none focus:border-brand">
                <option value="ieee">IEEE [1]</option>
                <option value="bibtex">BibTeX \cite{'{key}'}</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-ink-soft">Depth
              <select value={deep ? 'deep' : 'flat'} onChange={(e) => setDeep(e.target.value === 'deep')} className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink outline-none focus:border-brand">
                <option value="deep">Sections and subsections</option>
                <option value="flat">Sections only</option>
              </select>
            </label>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <section aria-label="Outline" className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-sans text-base font-semibold tracking-normal text-ink">{editing ? 'Markdown source' : 'Outline'}</h3>
              <div className="flex gap-2">
                {!editing && (
                  <button type="button" onClick={() => setClosed(allClosed ? new Set() : new Set(outline.sections.map((s) => s.id)))}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-xs font-medium text-ink transition-colors hover:bg-sunken">
                    <ChevronsUpDown aria-hidden size={14} /> {allClosed ? 'Expand all' : 'Collapse all'}
                  </button>
                )}
                <button type="button" aria-pressed={editing} onClick={() => setEditing((e) => !e)}
                  className={clsx('inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors', editing ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong bg-surface text-ink hover:bg-sunken')}>
                  <Pencil aria-hidden size={14} /> Edit Markdown
                </button>
              </div>
            </div>

            {editing ? (
              <>
                <label htmlFor="outline-md" className="sr-only">Outline in Markdown</label>
                <textarea id="outline-md" value={markdown} onChange={(e) => setDraft(e.target.value)} spellCheck={false}
                  className="h-[28rem] w-full resize-y rounded-xl border border-line bg-canvas p-4 font-mono text-[0.8rem] leading-relaxed text-ink outline-none focus:border-brand" />
                {draft !== null && <button type="button" onClick={() => setDraft(null)} className="text-xs font-medium text-brand underline">Discard my edits</button>}
              </>
            ) : (
              <>
                <article className={clsx(card, 'p-4')}>
                  <p className="flex items-center gap-2.5">
                    <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-md bg-brand font-mono text-xs font-medium text-white">0</span>
                    <span className="flex-1 font-sans text-[0.8rem] font-semibold uppercase tracking-[0.04em] text-brand">Title and abstract</span>
                    {verified > 0 && <span className="rounded-md bg-ok-bg px-2 py-0.5 font-mono text-[0.7rem] text-ok">{verified} quotes verified</span>}
                  </p>
                  <div className="mt-3 rounded-lg border border-line bg-canvas px-3 py-2.5">
                    <p className="font-mono text-[0.65rem] uppercase tracking-[0.08em] text-ink-faint">Proposed title</p>
                    <h4 className="mt-1 font-sans text-lg font-semibold leading-snug tracking-normal text-ink">{outline.title}</h4>
                  </div>
                  <p className={clsx('mt-2 rounded-lg border border-dashed border-line-strong p-3 text-sm leading-relaxed', outline.abstract.filled ? 'text-ink' : 'text-ink-faint')}>{outline.abstract.text}</p>
                  {outline.keywords.length > 0 && (
                    <p className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-ink-soft">
                      Keywords:
                      {outline.keywords.map((k) => <span key={k} className="rounded-md border border-line bg-canvas px-2 py-0.5 font-mono text-[0.7rem] text-ink">{k}</span>)}
                    </p>
                  )}
                </article>

                {outline.sections.map((s, i) => {
                  const open = !closed.has(s.id)
                  return (
                    <article key={s.id} className={card}>
                      <button type="button" aria-expanded={open} onClick={() => toggle(s.id)} className="flex w-full items-center gap-2.5 px-4 py-3 text-left">
                        <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-md bg-brand font-mono text-xs font-medium text-white">{i + 1}</span>
                        <span className="min-w-0 flex-1 font-sans text-[0.8rem] font-semibold uppercase tracking-[0.04em] text-brand">{s.title}</span>
                        {s.target && <span className="hidden font-mono text-[0.7rem] text-ink-faint sm:inline">{s.target}</span>}
                        <ChevronDown aria-hidden size={16} className={clsx('shrink-0 text-ink-faint transition-transform', open && 'rotate-180')} />
                      </button>
                      {open && (
                        <div className="space-y-3 border-t border-line px-4 py-3">
                          {(deep ? s.subs : [{ id: s.id, title: '', text: s.subs.filter((x) => x.filled).map((x) => x.text).join('\n') || s.subs[0].text, filled: s.subs.some((x) => x.filled) }]).map((x) => (
                            <div key={x.id} className={deep ? 'border-l-[3px] border-brand pl-3' : ''}>
                              {deep && <h4 className="font-sans text-sm font-semibold tracking-normal text-ink">{x.id} {x.title}</h4>}
                              <p className={clsx('whitespace-pre-line text-sm leading-relaxed', x.filled ? 'text-ink-soft' : 'italic text-ink-faint')}>{x.text}</p>
                            </div>
                          ))}
                          {s.paperIds.length > 0 && (
                            <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-faint">
                              Sources:
                              {s.paperIds.map((id) => { const n = papers.findIndex((p) => p.id === id); return n < 0 ? null : <span key={id} className="rounded-md bg-info-bg px-1.5 py-0.5 font-mono text-[0.7rem] text-info">{style === 'ieee' ? `[${n + 1}]` : citeKey(papers[n])}</span> })}
                            </p>
                          )}
                        </div>
                      )}
                    </article>
                  )
                })}
              </>
            )}
          </section>

          <aside aria-label="Evidence" className="min-w-0 space-y-4">
            <h3 className="font-sans text-base font-semibold tracking-normal text-ink">Evidence &amp; sources</h3>
            <section className={clsx(card, 'p-4')}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 font-sans text-base font-semibold tracking-normal text-ink"><Quote aria-hidden size={16} className="text-brand" /> Linked papers</h3>
                <span className="rounded-md bg-info-bg px-2 py-0.5 font-mono text-xs text-info">{papers.length} linked</span>
              </div>
              <p className="mt-1 text-xs text-ink-soft">{papers.some((p) => p.selection === 'selected') ? 'The papers you included.' : 'No paper is included yet, so the best-ranked ones are used.'}</p>
              <ul className="mt-3 space-y-2">
                {papers.length === 0 && <li className="text-sm text-ink-faint">No papers yet. Find papers and include them first.</li>}
                {papers.slice(0, 6).map((p, i) => (
                  <li key={p.id} className="rounded-lg border border-line bg-canvas p-3">
                    <p className="flex items-center justify-between gap-2 font-mono text-[0.68rem] text-ink-faint">
                      <span className="truncate">{[p.venue, p.year].filter(Boolean).join(' · ')}</span>
                      <span className="shrink-0 text-ink-soft">{style === 'ieee' ? `[${i + 1}]` : `\\cite{${citeKey(p)}}`}</span>
                    </p>
                    <p className="mt-1 line-clamp-2 text-sm text-ink">{p.authors[0] ? `${p.authors[0]}${p.authors.length > 1 ? ' et al.' : ''}. ` : ''}{p.title}</p>
                    <p className="mt-1 text-xs text-ink-faint">{p.citations} citations</p>
                  </li>
                ))}
              </ul>
              {papers.length > 6 && <p className="mt-2 text-center text-xs text-ink-faint">and {papers.length - 6} more in the references</p>}
            </section>

            <section className={clsx(card, 'p-4')}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-sans text-base font-semibold tracking-normal text-ink">Readiness</h3>
                <p className={clsx('tabular font-display text-3xl leading-none', tone)}>{ready.score}<span className="text-sm text-ink-faint">/100</span></p>
              </div>
              <p className="mt-1 text-xs text-ink-soft">Counted from what the project records, not estimated by the AI. {direction ? '' : 'No research direction yet.'}</p>
              <ul className="mt-3 space-y-3">
                {ready.items.map((it) => (
                  <li key={it.label}>
                    <p className="flex items-center justify-between text-sm text-ink"><span>{it.label}</span><span className="tabular font-medium">{it.percent}%</span></p>
                    <span aria-hidden className="mt-1 block h-1.5 overflow-hidden rounded-full bg-sunken"><span className={clsx('block h-full rounded-full', it.percent >= 70 ? 'bg-ok' : 'bg-brand')} style={{ width: `${it.percent}%` }} /></span>
                    <p className="mt-0.5 text-xs text-ink-faint">{it.detail}</p>
                  </li>
                ))}
              </ul>
              {verified === 0 && bundle.evidence.length > 0 && <p className="mt-3 rounded-lg bg-warn-bg px-3 py-2 text-xs text-warn">No evidence quote is verified yet. Check them in the Compare tab (pick a value) or on Evidence &amp; history before you rely on this outline.</p>}
            </section>
          </aside>
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-canvas px-5 py-3">
          <p className="mr-auto min-w-0 text-xs text-ink-faint">{draft !== null ? 'You edited the Markdown.' : 'Generated from the current project data.'} Project: <span className="font-medium text-ink-soft">{bundle.project.title}</span></p>
          <button type="button" onClick={onClose} className="h-10 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition-colors hover:bg-sunken">Close</button>
          <button type="button" onClick={copy} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition-colors hover:bg-sunken">
            {copied ? <Check aria-hidden size={15} /> : <Copy aria-hidden size={15} />} {copied ? 'Copied' : 'Copy Markdown'}
          </button>
          <button type="button" onClick={download} className="btn-aurora inline-flex h-10 items-center gap-1.5 rounded-lg px-4 text-sm font-semibold">
            <Download aria-hidden size={15} /> Download .md
          </button>
        </footer>
      </div>
    </div>
  )
}
