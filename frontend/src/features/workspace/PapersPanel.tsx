import { useState } from 'react'
import clsx from 'clsx'
import { Check, ExternalLink, Loader2, Trash2, X } from 'lucide-react'
import { removePaper, saveNote } from '@/api/client'
import { Badge } from '@/components/ui'
import { LevelBadge } from '@/components/badges'
import { authorsShort } from '@/lib/labels'
import { Search } from 'lucide-react'
import { useProject } from '@/store/project'
import type { Paper } from '@/types'
import { AskButton, CARD, Chips, H3, RankBadge, Stat, StatRow, SUMMARY, Toolbar, byRank, stagger } from './shared'

const READ_OPTIONS: { id: Paper['readStatus']; label: string }[] = [
  { id: 'unread', label: 'Unread' }, { id: 'reading', label: 'Reading' }, { id: 'read', label: 'Read' },
]

type Which = 'all' | 'included' | 'excluded' | 'undecided'

export function PapersPanel({ onAsk }: { onAsk: (text: string) => void }) {
  const { bundle, updatePaper, thinking } = useProject()
  const b = bundle!
  const [which, setWhich] = useState<Which>('all')
  const [q, setQ] = useState('')
  const term = q.trim().toLowerCase()
  const papers = [...b.papers].sort(byRank)
    .filter((p) => which === 'all' || (which === 'included' ? p.selection === 'selected' : which === 'excluded' ? p.selection === 'excluded' : p.selection === 'candidate'))
    .filter((p) => !term || `${p.title} ${p.authors.join(' ')} ${p.venue}`.toLowerCase().includes(term))
  const included = b.papers.filter((p) => p.selection === 'selected').length
  const excluded = b.papers.filter((p) => p.selection === 'excluded').length
  return (
    <>
      <StatRow>
        <Stat label="Found" value={b.papers.length} />
        <Stat label="Included" value={included} tone="brand" hint="Used for comparing" />
        <Stat label="Excluded" value={excluded} />
        <Stat label="Analysed" value={b.analyses.length} hint="In the matrix" />
      </StatRow>
      <Toolbar action={<AskButton busy={thinking} onClick={() => onAsk('Find papers')}>Find more papers</AskButton>}>
        <Chips<Which> label="Show papers" value={which} onChange={setWhich} options={[
          { id: 'all', label: 'All', count: b.papers.length },
          { id: 'included', label: 'Included', count: included },
          { id: 'excluded', label: 'Excluded', count: excluded },
          { id: 'undecided', label: 'Not decided', count: b.papers.length - included - excluded },
        ]} />
        <label className="relative">
          <span className="sr-only">Search papers</span>
          <Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search papers"
            className="h-8 w-44 rounded-full border border-line-strong bg-surface pl-8 pr-3 text-xs outline-none focus:border-brand" />
        </label>
      </Toolbar>
      <p className="mb-3 text-sm text-ink-soft">Include the papers you want me to read and compare. Excluding one keeps it on the list but out of the analysis.</p>
      {papers.length === 0 && <p className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-soft">No paper matches.</p>}
      <ul className="space-y-3">
        {papers.map((p, i) => <PaperCard key={p.id} i={i} p={p} onSelect={(selection) => updatePaper(p.id, { selection })} />)}
      </ul>
    </>
  )
}

/** Your own notes and bookkeeping for one paper, kept apart from what was extracted from it. */
function PaperTools({ p }: { p: Paper }) {
  const { bundle, updatePaper, refresh } = useProject()
  const [note, setNote] = useState(p.note ?? '')
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const projectId = bundle!.project.id
  const save = async () => {
    setState('saving')
    try { await saveNote(projectId, p.id, note); await refresh(); setState('saved') } catch { setState('failed') }
  }
  const remove = async () => {
    if (!window.confirm(`Remove “${p.title}” from this project?`)) return
    try { await removePaper(projectId, p.id); await refresh() } catch { setState('failed') }
  }
  return (
    <div className="mt-3 space-y-2.5 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span id={`read-${p.id}`} className="text-xs font-medium text-ink-soft">Reading</span>
        <div role="group" aria-labelledby={`read-${p.id}`} className="flex gap-1">
          {READ_OPTIONS.map((o) => (
            <button key={o.id} type="button" aria-pressed={p.readStatus === o.id} onClick={() => updatePaper(p.id, { readStatus: o.id })}
              className={clsx('h-7 rounded-full px-3 text-xs font-medium transition-colors',
                p.readStatus === o.id ? 'btn-aurora text-night' : 'border border-line-strong text-ink-soft hover:border-brand hover:text-brand')}>
              {o.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={remove} className="ml-auto inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs text-ink-faint transition-colors hover:bg-bad-bg hover:text-bad">
          <Trash2 aria-hidden size={13} /> Remove
        </button>
      </div>
      <div>
        <label htmlFor={`note-${p.id}`} className="text-xs font-medium text-ink-soft">Your note <span className="font-normal text-ink-faint">(only you wrote this)</span></label>
        <textarea id={`note-${p.id}`} rows={2} value={note} onChange={(e) => { setNote(e.target.value); setState('idle') }}
          className="mt-1 w-full resize-none rounded-lg border border-line-strong bg-canvas px-3 py-2 text-sm outline-none focus:border-brand" />
        <div className="mt-1 flex items-center gap-2">
          <button type="button" onClick={save} disabled={state === 'saving' || note === (p.note ?? '')}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line-strong px-3 text-xs font-medium text-ink-soft hover:border-brand hover:text-brand disabled:opacity-40">
            {state === 'saving' && <Loader2 aria-hidden size={12} className="animate-spin" />}Save note
          </button>
          <span role="status" className="text-xs text-ink-faint">{state === 'saved' ? 'Saved' : state === 'failed' ? 'Could not save, try again' : ''}</span>
        </div>
      </div>
    </div>
  )
}

function PaperCard({ p, i, onSelect }: { p: Paper; i: number; onSelect: (s: Paper['selection']) => void }) {
  const included = p.selection === 'selected'
  const excluded = p.selection === 'excluded'
  return (
    <li style={stagger(i)} className={clsx(CARD, 'relative overflow-hidden', included && '!border-brand/50', excluded && 'opacity-55')}>
      {included && <span aria-hidden className="bg-brand absolute inset-y-0 left-0 w-1" />}
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className={H3}>{p.title}</h3>
          <p className="mt-1 text-xs text-ink-soft">{authorsShort(p.authors)} · {p.year} · {p.venue}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {p.rank && <RankBadge rank={p.rank} />}
            <LevelBadge level={p.level} short />
            {p.duplicateOf && <Badge tone="warn">Duplicate</Badge>}
            <span className="tabular text-xs text-ink-faint">{p.citations} citations</span>
            {/* The backend does not score relevance yet; showing "0% match" would claim a measurement that was never made */}
            {p.relevance > 0 && (
              <span className="flex items-center gap-1.5 text-xs text-ink-faint" title="How closely this matches your idea">
                <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-sunken">
                  <span className="bg-brand pip-in block h-full rounded-full" style={{ width: `${p.relevance}%`, ...stagger(i) }} />
                </span>
                <span className="tabular">{p.relevance}% match</span>
              </span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => onSelect(included ? 'candidate' : 'selected')} aria-pressed={included}
            className={clsx('inline-flex h-9 items-center gap-1 rounded-full px-3.5 text-sm font-medium transition-[background-color,color,transform] duration-200 active:scale-90',
              included ? 'btn-aurora text-night' : 'border border-line-strong text-ink-soft hover:border-brand hover:text-brand')}>
            {included && <Check aria-hidden size={14} strokeWidth={3} />}{included ? 'Included' : 'Include'}
          </button>
          <button type="button" onClick={() => onSelect(excluded ? 'candidate' : 'excluded')} aria-label={excluded ? 'Restore paper' : 'Exclude paper'} title={excluded ? 'Restore' : 'Exclude'}
            className="inline-flex size-9 items-center justify-center rounded-full text-ink-faint transition-colors hover:bg-bad-bg hover:text-bad">
            <X aria-hidden size={16} />
          </button>
        </div>
      </div>
      <details className="mt-3 text-sm">
        <summary className={SUMMARY}>Abstract</summary>
        <p className="mt-1.5 font-serif text-ink-soft">{p.abstract}</p>
        {p.url && (
          <a href={p.url} target="_blank" rel="noreferrer" className="mt-1.5 inline-flex items-center gap-1 text-xs">
            Open source <ExternalLink aria-hidden size={12} />
          </a>
        )}
      </details>
      <details className="mt-2 text-sm">
        <summary className={SUMMARY}>Notes and reading status</summary>
        <PaperTools p={p} />
      </details>
    </li>
  )
}
