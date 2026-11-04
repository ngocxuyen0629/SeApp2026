import { useState, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import { Check, ClipboardList, ExternalLink, FileText, History, Lightbulb, Loader2, Search, Table2, Telescope, Trash2, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { removePaper, saveNote, verifyEvidence, type ResultsTab } from '@/api/client'
import { useProject } from '@/store/project'
import { Badge } from '@/components/ui'
import { SpotCard } from '@/components/motion/Spotlight'
import { CountUp } from '@/components/motion/CountUp'
import { GapStatusBadge, LevelBadge, VerificationBadge } from '@/components/badges'
import { ActivityPanel } from './ActivityPanel'
import { ProfilePanel } from './ProfilePanel'
import { FIELDS, authorsShort } from '@/lib/labels'
import type { Direction, Evidence, Gap, Paper } from '@/types'

const TABS: { id: ResultsTab; label: string; icon: LucideIcon; ask?: string }[] = [
  { id: 'profile', label: 'Profile', icon: ClipboardList, ask: 'Help me clarify my idea' },
  { id: 'papers', label: 'Papers', icon: FileText, ask: 'Find papers' },
  { id: 'matrix', label: 'Compare', icon: Table2, ask: 'Compare methods' },
  { id: 'gaps', label: 'Gaps', icon: Search, ask: 'Show research gaps' },
  { id: 'directions', label: 'Directions', icon: Lightbulb, ask: 'Suggest directions' },
  { id: 'activity', label: 'Activity', icon: History },
]

const stagger = (i: number) => ({ '--i': i }) as CSSProperties
const CARD = 'card-in rounded-2xl border border-line bg-surface p-4 transition-[box-shadow,transform,border-color] duration-300 hover:-translate-y-0.5 hover:border-lilac/50 hover:shadow-pop'
const H3 = 'font-sans text-[0.95rem] font-semibold leading-snug tracking-normal'
const SUMMARY = 'cursor-pointer text-xs font-medium text-brand transition-colors hover:text-brand-hover'

export function ResultsPanel({ tab, onTab, onAsk }: {
  tab: ResultsTab; onTab: (t: ResultsTab) => void; onAsk: (text: string) => void
}) {
  const { bundle } = useProject()
  if (!bundle) return null
  const counts: Record<ResultsTab, number> = {
    profile: bundle.profile.filter((f) => f.value).length, papers: bundle.papers.length, matrix: bundle.analyses.length,
    gaps: bundle.gaps.length, directions: bundle.directions.length, activity: bundle.history.length,
  }
  // The profile always has its (possibly empty) fields to show once a session exists
  const isEmpty = tab === 'profile' ? bundle.profile.length === 0 : counts[tab] === 0
  const index = TABS.findIndex((t) => t.id === tab)
  const current = TABS[index]

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label="Results" className="relative grid shrink-0 grid-cols-6 border-b border-line bg-surface/80 backdrop-blur">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls="results-body"
            onClick={() => onTab(t.id)}
            className={clsx('group flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[0.7rem] transition-colors 2xl:flex-row 2xl:gap-1.5 2xl:text-sm',
              tab === t.id ? 'font-semibold text-brand' : 'text-ink-soft hover:text-ink')}>
            <t.icon aria-hidden size={16} className="transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:rotate-[-6deg]" />
            <span className="flex items-center gap-1">
              {t.label}
              {counts[t.id] > 0 && <span className="tabular rounded-full bg-brand-soft px-1.5 text-[0.7rem] text-brand">{counts[t.id]}</span>}
            </span>
          </button>
        ))}
        <span aria-hidden className="bg-brand absolute bottom-0 left-0 h-[3px] w-1/6 rounded-full transition-transform duration-500 [transition-timing-function:var(--ease-out)]"
          style={{ transform: `translateX(${index * 100}%)` }} />
      </div>

      <div id="results-body" role="tabpanel" aria-labelledby={`tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-6">
        {isEmpty ? (
          <div className="page-enter mx-auto mt-16 flex max-w-sm flex-col items-center text-center">
            <span className="bg-brand flex size-16 items-center justify-center rounded-full text-white [animation:float_5s_ease-in-out_infinite]">
              <Telescope aria-hidden size={28} />
            </span>
            <p className="mt-5 font-display text-2xl">Nothing here yet</p>
            <p className="mt-1 text-sm text-ink-soft">Ask the AI in the chat and the results will show up here.</p>
            {current.ask && (
              <button type="button" onClick={() => onAsk(current.ask!)}
                className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold text-night">
                {current.ask}
              </button>
            )}
          </div>
        ) : (
          <div key={tab}>
            <p className="mb-4 text-sm text-ink-soft">{SUMMARY_LINE[tab](counts[tab])}</p>
            {tab === 'profile' && <ProfilePanel />}
            {tab === 'papers' && <Papers />}
            {tab === 'matrix' && <Matrix />}
            {tab === 'gaps' && <Gaps />}
            {tab === 'directions' && <Directions />}
            {tab === 'activity' && <ActivityPanel />}
          </div>
        )}
      </div>
    </div>
  )
}

const SUMMARY_LINE: Record<ResultsTab, (n: number) => ReactNode> = {
  profile: (n) => <><b className="tabular font-display text-2xl font-normal text-ink"><CountUp to={n} duration={900} /></b> {n === 1 ? 'detail' : 'details'} filled in. Fix anything the AI got wrong; only you can confirm.</>,
  activity: (n) => <><b className="tabular font-display text-2xl font-normal text-ink"><CountUp to={n} duration={900} /></b> {n === 1 ? 'thing has' : 'things have'} happened in this project.</>,
  papers: (n) => <><b className="tabular font-display text-2xl font-normal text-ink"><CountUp to={n} duration={900} /></b> {n === 1 ? 'paper' : 'papers'} shortlisted. Include the ones you want analysed.</>,
  matrix: (n) => <><b className="tabular font-display text-2xl font-normal text-ink"><CountUp to={n} duration={900} /></b> {n === 1 ? 'paper' : 'papers'} compared. Empty cells mean the paper does not say.</>,
  gaps: (n) => <><b className="tabular font-display text-2xl font-normal text-ink"><CountUp to={n} duration={900} /></b> candidate {n === 1 ? 'gap' : 'gaps'}, each backed by the evidence below.</>,
  directions: (n) => <><b className="tabular font-display text-2xl font-normal text-ink"><CountUp to={n} duration={900} /></b> {n === 1 ? 'direction' : 'directions'} that came out of the gaps. Choose the one you want to pursue.</>,
}

function Papers() {
  const { bundle, updatePaper } = useProject()
  const papers = [...bundle!.papers].sort(byRank)
  return (
    <ul className="space-y-3">
      {papers.map((p, i) => <PaperCard key={p.id} i={i} p={p} onSelect={(selection) => updatePaper(p.id, { selection })} />)}
    </ul>
  )
}

/** Best-ranked first; papers without a rank fall back to how well they match the idea. */
function byRank(a: Paper, b: Paper) {
  if (a.rank && b.rank) return a.rank.rank - b.rank.rank
  if (a.rank || b.rank) return a.rank ? -1 : 1
  return b.relevance - a.relevance
}

const RANK_LABELS: Record<string, string> = {
  completeness: 'Fields reported', evidence: 'Backed by quotes', confidence: 'Extraction confidence',
  citations: 'Citations', recency: 'Recency',
}

function RankBadge({ rank }: { rank: NonNullable<Paper['rank']> }) {
  const why = Object.entries(rank.breakdown).map(([k, v]) => `${RANK_LABELS[k] ?? k}: ${v}`).join('\n')
  return (
    <span className="tabular inline-flex items-center rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand"
      title={`Score ${rank.score}/100\n${why}`} aria-label={`Rank ${rank.rank}, score ${rank.score} out of 100`}>
      #{rank.rank}
    </span>
  )
}

const READ_OPTIONS: { id: Paper['readStatus']; label: string }[] = [
  { id: 'unread', label: 'Unread' }, { id: 'reading', label: 'Reading' }, { id: 'read', label: 'Read' },
]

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
    <li style={stagger(i)} className={clsx(CARD, included && '!border-brand/50 shadow-[0_0_0_3px_rgb(75_91_200/0.15)]', excluded && 'opacity-55')}>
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
            {p.relevance > 0 && <span className="flex items-center gap-1.5 text-xs text-ink-faint" title="How closely this matches your idea">
              <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-sunken">
                <span className="bg-brand pip-in block h-full rounded-full" style={{ width: `${p.relevance}%`, ...stagger(i) }} />
              </span>
              <span className="tabular">{p.relevance}% match</span>
            </span>}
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

/** The source quote behind a matrix cell, with the user's own check of it. */
function CellQuote({ evidence }: { evidence: Evidence }) {
  const { bundle, refresh } = useProject()
  const [busy, setBusy] = useState(false)
  const set = async (status: 'verified' | 'rejected' | 'unchecked') => {
    setBusy(true)
    try { await verifyEvidence(bundle!.project.id, evidence.id, status); await refresh() } catch { /* status stays as it was */ } finally { setBusy(false) }
  }
  return (
    <details className="mt-1.5">
      <summary className={SUMMARY}>Source quote</summary>
      <blockquote className="mt-1 border-l-2 border-line pl-2 font-serif text-ink-soft">“{evidence.quote}”</blockquote>
      <p className="mt-1 text-ink-faint">{evidence.location ? `Location: ${evidence.location}` : 'No location was reported for this quote.'}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <VerificationBadge status={evidence.verification} />
        <button type="button" disabled={busy} onClick={() => set(evidence.verification === 'verified' ? 'unchecked' : 'verified')} aria-pressed={evidence.verification === 'verified'}
          className="h-6 rounded-full border border-line-strong px-2.5 text-[0.7rem] font-medium text-ink-soft hover:border-brand hover:text-brand disabled:opacity-50">
          {evidence.verification === 'verified' ? 'Undo' : 'It matches'}
        </button>
        {evidence.verification !== 'rejected' && (
          <button type="button" disabled={busy} onClick={() => set('rejected')}
            className="h-6 rounded-full border border-line-strong px-2.5 text-[0.7rem] font-medium text-ink-soft hover:border-bad hover:text-bad disabled:opacity-50">
            It does not match
          </button>
        )}
      </div>
    </details>
  )
}

function Matrix() {
  const { bundle } = useProject()
  const b = bundle!
  const quotes = new Map(b.evidence.map((e) => [e.id, e]))
  const rows = b.analyses.map((a) => ({ a, paper: b.papers.find((p) => p.id === a.paperId)! })).filter((r) => r.paper)
    .sort((x, y) => byRank(x.paper, y.paper))
  return (
    <div className="card-in overflow-x-auto rounded-2xl border border-line bg-surface">
      <table className="w-max min-w-full border-collapse text-left text-sm">
        <caption className="sr-only">Papers compared across research fields. “Not reported” means the paper does not say.</caption>
        <thead>
          <tr className="border-b border-line bg-sunken text-xs">
            <th scope="col" className="sticky left-0 z-10 w-56 bg-sunken px-3 py-2.5 font-semibold">Paper</th>
            {FIELDS.map((f) => <th key={f.key} scope="col" className="w-60 px-3 py-2.5 font-semibold" title={f.hint}>{f.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ a, paper }) => (
            <tr key={a.paperId} className="group border-b border-line align-top transition-colors last:border-0 hover:bg-brand-soft/50">
              <th scope="row" className="sticky left-0 z-10 bg-surface px-3 py-2.5 text-xs font-medium transition-colors group-hover:bg-brand-soft">
                {paper.rank && <RankBadge rank={paper.rank} />} {paper.title}
                <span className="mt-1 block font-normal text-ink-faint">{authorsShort(paper.authors)}, {paper.year}</span>
              </th>
              {FIELDS.map((f) => {
                const cell = a.cells[f.key]
                const v = cell?.value
                const ev = cell?.evidenceId ? quotes.get(cell.evidenceId) : undefined
                return (
                  <td key={f.key} className="px-3 py-2.5 text-xs leading-relaxed">
                    {v ?? <span className="text-ink-faint">Not reported</span>}
                    {v && ev && <CellQuote evidence={ev} />}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const RELATION_LABEL: Record<string, string> = { supporting: 'Supports', contradicting: 'Contradicts', contextual: 'Context' }

function Gaps() {
  const { bundle, reviewGap } = useProject()
  const [busy, setBusy] = useState<string | null>(null)
  const quote = new Map(bundle!.evidence.map((e) => [e.id, e]))
  const verdict = async (id: string, v: Parameters<typeof reviewGap>[1]) => {
    setBusy(id)
    try { await reviewGap(id, v) } catch { /* the gap keeps its previous status */ } finally { setBusy(null) }
  }
  return (
    <ul className="space-y-3">
      {bundle!.gaps.map((g: Gap, i) => {
        const pass = g.checks.filter((c) => c.result === 'pass').length
        return (
          <li key={g.id} style={stagger(i)} className={CARD}>
            <SpotCard className="-m-4 rounded-2xl p-4" spot="rgb(198 136 235 / 0.16)">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="brand">{g.type}</Badge>
                <GapStatusBadge status={g.status} />
              </div>
              <h3 className={clsx(H3, 'mt-2.5', g.status === 'refuted' && 'text-ink-faint line-through')}>{g.title}</h3>
              <p className="mt-1 text-sm text-ink-soft">{g.description}</p>
              <p className="tabular mt-2.5 text-xs text-ink-faint">
                {g.relatedPaperIds.length} papers · {g.links.length} quotes{g.checks.length > 0 && <> · {pass}/{g.checks.length} checks passed</>}
              </p>
              <details className="mt-2 text-sm">
                <summary className={SUMMARY}>Why the AI thinks so</summary>
                <p className="mt-1.5 text-ink-soft">{g.reasoning}</p>
                {g.knownLimitations.length > 0 && (
                  <>
                    <p className="mt-2 text-xs font-semibold">Keep in mind</p>
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-ink-soft">
                      {g.knownLimitations.map((k) => <li key={k}>{k}</li>)}
                    </ul>
                  </>
                )}
                {g.links.length > 0 && (
                  <>
                    <p className="mt-2 text-xs font-semibold">
                      Evidence <span className="font-normal text-ink-faint">
                        ({g.links[0].claimKind === 'explicit_limitation' ? 'stated by the authors' : 'inferred by the AI'})
                      </span>
                    </p>
                    <ul className="mt-0.5 space-y-1.5 text-ink-soft">
                      {g.links.map((l) => (
                        <li key={`${l.evidenceId}-${l.relation}`} className="border-l-2 border-line pl-2.5">
                          <span className="text-xs font-medium text-ink">{RELATION_LABEL[l.relation]}: </span>
                          <q className="font-serif">{quote.get(l.evidenceId)?.quote ?? 'Quote not available'}</q>
                          {l.explanation && <span className="block text-xs text-ink-faint">{l.explanation}</span>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {g.checks.length > 0 && (
                  <>
                    <p className="mt-2 text-xs font-semibold">Still to check</p>
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-ink-soft">
                      {g.checks.map((c) => <li key={c.id}>{c.label}</li>)}
                    </ul>
                  </>
                )}
                {g.questions.length > 0 && (
                  <>
                    <p className="mt-2 text-xs font-semibold">Possible research questions</p>
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-ink-soft">
                      {g.questions.map((q) => <li key={q}>{q}</li>)}
                    </ul>
                  </>
                )}
              </details>
              <div className="mt-3 flex flex-wrap gap-2">
                {([['evidence_supported', 'Evidence supports it'], ['refuted', 'Not supported']] as const).map(([v, label]) => (
                  <button key={v} type="button" disabled={busy === g.id} aria-pressed={g.status === v} onClick={() => verdict(g.id, v)}
                    className={clsx('inline-flex h-8 items-center rounded-full px-3.5 text-xs font-medium transition-[background-color,color,transform] duration-200 active:scale-90 disabled:opacity-50',
                      g.status === v ? 'btn-aurora text-night' : 'border border-line-strong text-ink-soft hover:border-brand hover:text-brand')}>
                    {label}
                  </button>
                ))}
              </div>
            </SpotCard>
          </li>
        )
      })}
    </ul>
  )
}

function Score({ label, value, i }: { label: string; value: number; i: number }) {
  return (
    <span className="flex items-center justify-between gap-3 sm:justify-start" role="img" aria-label={`${label}: ${value} out of 5`}>
      <span aria-hidden className="w-20 text-xs text-ink-soft">{label}</span>
      <span aria-hidden className="flex gap-0.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={clsx('pip-in h-2 w-4 rounded-[3px]', n <= value ? 'bg-brand' : 'bg-line')} style={stagger(i + n)} />
        ))}
      </span>
      <span aria-hidden className="tabular text-sm font-semibold">{value}</span>
    </span>
  )
}

function Directions() {
  const { bundle, setDirection } = useProject()
  const list = [...bundle!.directions].sort((a, b) => a.rank - b.rank)
  return (
    <ul className="space-y-3">
      {list.map((d: Direction, i) => {
        const chosen = d.selection === 'selected'
        return (
          <li key={d.id} style={stagger(i)} className={clsx(CARD, chosen && '!border-brand/50 shadow-[0_0_0_3px_rgb(75_91_200/0.15)]')}>
            <div className="flex items-start gap-3">
              {d.assessed !== false && <span aria-hidden className="font-display text-5xl leading-none text-brand">{d.rank}</span>}
              <div className="min-w-0 flex-1">
                <h3 className={H3}>{d.title}</h3>
                <p className="mt-1.5 font-serif text-sm italic text-ink-soft">{d.researchQuestion}</p>
              </div>
            </div>
            {d.assessed === false ? (
              <p className="mt-3 text-xs text-ink-faint">Not scored yet. Novelty, feasibility and impact have not been assessed, so this list is not a ranking.</p>
            ) : (
              <div className="mt-3 grid gap-1.5 sm:grid-cols-3 sm:gap-4">
                <Score label="Novelty" value={d.novelty.value} i={i} />
                <Score label="Feasibility" value={d.feasibility.value} i={i} />
                <Score label="Impact" value={d.impact.value} i={i} />
              </div>
            )}
            <details className="mt-3 text-sm">
              <summary className={SUMMARY}>Details</summary>
              <p className="mt-1.5 text-ink-soft"><span className="font-medium text-ink">Why: </span>{d.rationale}</p>
              <p className="mt-1.5 text-ink-soft"><span className="font-medium text-ink">Method: </span>{d.method}</p>
              {d.uncertainties.length > 0 && (
                <p className="mt-1.5 text-ink-soft"><span className="font-medium text-ink">Uncertain: </span>{d.uncertainties.join('; ')}</p>
              )}
            </details>
            <button type="button" onClick={() => setDirection(d.id, chosen ? 'proposed' : 'selected')} aria-pressed={chosen}
              className={clsx('mt-3 inline-flex h-9 items-center gap-1 rounded-full px-4 text-sm font-medium transition-[background-color,color,transform] duration-200 active:scale-90',
                chosen ? 'btn-aurora text-night' : 'border border-line-strong text-ink-soft hover:border-brand hover:text-brand')}>
              {chosen && <Check aria-hidden size={14} strokeWidth={3} />}{chosen ? 'Chosen' : 'Choose this'}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
