import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import clsx from 'clsx'
import { ArrowRight, Check, CheckCheck, ChevronRight, CircleHelp, Lightbulb, Quote } from 'lucide-react'
import { describeError, type ResultsTab } from '@/api/client'
import { Badge } from '@/components/ui'
import { GapStatusBadge } from '@/components/badges'
import { useProject } from '@/store/project'
import type { Gap } from '@/types'
import { AskButton, BusyNotice, Chips, H3, SECTION, Stat, StatRow, Toolbar, stagger } from './shared'
import { M6Report } from './M6Report'

/** Plain words for the AI's refutation-criteria effects and scope keys; unknown codes fall back to sentence case. */
const EFFECT: Record<string, string> = { REFUTE: 'Would refute the gap', NARROW: 'Would narrow the gap', WEAKEN: 'Would weaken the gap' }
const SCOPE_KEY: Record<string, string> = {
  problem: 'Problem', population: 'Population', context: 'Context', method: 'Method', dataset: 'Dataset', outcome: 'Outcome',
}
/** A known label for a code, else the code in sentence case (underscores as spaces). Free text with spaces is kept. */
function readable(map: Record<string, string>, key: string | null | undefined): string {
  if (!key) return ''
  const known = map[key] ?? map[key.toUpperCase()] ?? map[key.toLowerCase()]
  if (known) return known
  if (/\s/.test(key.trim())) return key
  const text = key.replace(/[_-]+/g, ' ').trim().toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const RELATION: Record<string, { label: string; cls: string }> = {
  supporting: { label: 'Supports', cls: 'bg-ok-bg text-ok' },
  contradicting: { label: 'Contradicts', cls: 'bg-bad-bg text-bad' },
  contextual: { label: 'Context', cls: 'bg-neutral-bg text-neutral' },
}

/**
 * Candidate gaps as a list with the picked gap's reasoning, quotes and open questions beside it (or under it when the
 * sheet is narrow). Nothing here is a confirmed gap: only the user's own verdict changes a gap's status.
 */
type Which = 'all' | 'review' | 'supported' | 'refuted'
type AskAboutGap = (text: string, verificationGapId?: string) => void | Promise<void>

/**
 * The one primary action that ends a step: a button that starts or opens the next step, or, when the step cannot go
 * on yet, a disabled button with a short line saying what is missing.
 */
export function NextStep({ label, onClick, missing }: { label: ReactNode; onClick?: () => void; missing?: string }) {
  return <div className="mt-5 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 border-t border-line pt-4">
    {missing && <p className="min-w-0 flex-1 text-sm text-ink-soft">{missing}</p>}
    <button type="button" onClick={onClick} disabled={!onClick}
      className="btn-aurora inline-flex min-h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">
      {label}
    </button>
  </div>
}

export function GapsPanel({ wide, onAsk, onGapSelected, onNavigate, compact = false }: {
  wide: boolean; onAsk: AskAboutGap
  onGapSelected?: (id: string | undefined) => void
  /** Switches the workspace view; given, the panel ends with its next step (Directions). */
  onNavigate?: (tab: ResultsTab) => void
  compact?: boolean
}) {
  const { bundle, thinking, refresh } = useProject()
  const all = bundle!.gaps
  const [which, setWhich] = useState<Which>('all')
  const [newestFirst, setNewestFirst] = useState(true)
  const [query, setQuery] = useState('')
  const [type, setType] = useState('all')
  const of = (g: Gap) => (g.status === 'evidence_supported' ? 'supported' : g.status === 'refuted' ? 'refuted' : 'review')
  const gaps = all.filter((g) => (which === 'all' || of(g) === which) && (type === 'all' || g.type === type)
    && `${g.title} ${g.description}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => (newestFirst ? b.updatedAt.localeCompare(a.updatedAt) : a.title.localeCompare(b.title)))
  const detailRef = useRef<HTMLElement>(null)
  const [pickedId, setPickedId] = useState<string | null>(compact ? null : all[0]?.id ?? null)
  // null means the user collapsed the open gap (only possible in the stacked layout, where the detail sits under it)
  const explicitlyPicked = gaps.find((g) => g.id === pickedId)
  const picked = explicitlyPicked ?? (wide ? gaps[0] : undefined)
  useEffect(() => { onGapSelected?.(explicitlyPicked?.id) }, [explicitlyPicked?.id, onGapSelected])

  useEffect(() => {
    if (!compact || !pickedId) return
    detailRef.current?.focus({ preventScroll: true })
    detailRef.current?.scrollIntoView?.({ block: 'start' })
  }, [compact, pickedId])

  const supported = all.filter((g) => g.status === 'evidence_supported').length
  const refuted = all.filter((g) => g.status === 'refuted').length
  const open = all.length - supported - refuted
  const directionCount = bundle!.directions.length
  // Directions are not generated on request: gap discovery drafts some, and validating a gap proposes more.
  // The AI command text ('Verify “…”') is unchanged; only the visible wording says "validate".
  const next = !onNavigate || bundle!.loadErrors?.gaps ? null
    : directionCount > 0 ? <NextStep label={<>Go to Directions <ArrowRight aria-hidden size={15} /></>} onClick={() => onNavigate('directions')} />
      : all.length === 0 ? <NextStep label="Find gaps" onClick={thinking || bundle!.analyses.length === 0 ? undefined : () => void onAsk('Show research gaps')}
        missing={thinking ? 'Wait for the current step to finish.' : bundle!.analyses.length === 0 ? 'Compare at least one paper before looking for gaps.' : 'Directions come from research gaps. Find gaps in the compared papers first.'} />
        : <NextStep label={<>Go to Directions <ArrowRight aria-hidden size={15} /></>}
          missing="No directions yet. Open a gap and choose “Validate this gap” to get directions." />

  return (
    <>
      {compact && <header className="mb-3">
        <h2 className="font-sans text-lg font-semibold tracking-normal text-ink">Find gaps</h2>
        <p className="mt-0.5 text-sm text-ink-soft">Gaps the comparison suggests, each with the quotes behind it. Validate a gap to check it against new sources.</p>
      </header>}
      {!compact && <><header className="tab-hero mb-4">
        <p className={SECTION}>Research gap discovery</p>
        <h2 className="mt-1 font-sans text-xl font-semibold tracking-normal text-ink">Research gap explorer</h2>
        <p className="mt-1.5 text-sm text-ink-soft">Explore scoped research opportunities, trace their evidence and identify what still needs checking.</p>
      </header>
      <StatRow>
        <Stat icon={Lightbulb} label="Total gaps" value={all.length} hint={`${all.filter((g) => (g.claimOrigin ?? g.links[0]?.claimKind) === 'system_inference').length} AI-inferred`} tone="brand" />
        <Stat icon={Quote} label="Linked quotes" value={all.reduce((n, g) => n + g.links.length, 0)} hint="From the compared papers" />
        <Stat icon={CircleHelp} label="Needs verification" value={all.filter((g) => g.status === 'needs_verification').length} tone="warn" hint="Validate to check new sources" />
        <Stat icon={CheckCheck} label="Reviewed by you" value={supported + refuted} tone="ok" hint={`${supported} supported · ${refuted} not`} />
      </StatRow></>}
      {bundle!.loadErrors?.gaps && <div role="alert" className="mb-3 rounded-xl border border-bad/30 bg-bad-bg p-3 text-sm text-bad">Research gaps could not be loaded{bundle!.loadErrors.gapsReason ? `: ${bundle!.loadErrors.gapsReason}` : ''}. This does not mean the project has no gaps. <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading gaps</button></div>}
      {bundle!.loadErrors?.verification && <div role="alert" className="mb-3 rounded-xl border border-bad/30 bg-bad-bg p-3 text-sm text-bad">Saved source checks could not be loaded. <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading source checks</button></div>}
      <Toolbar action={(all.length > 0 || !next) && <AskButton busy={thinking || (all.length === 0 && bundle!.analyses.length === 0)} onClick={() => onAsk('Show research gaps')}>{all.length ? 'Look for gaps again' : 'Find gaps'}</AskButton>}>
        <Chips<Which> label="Show gaps" value={which} onChange={setWhich} options={[
          { id: 'all', label: 'All', count: all.length },
          { id: 'review', label: 'To review', count: open },
          { id: 'supported', label: 'Supported', count: supported },
          { id: 'refuted', label: 'Not supported', count: refuted },
        ]} />
        <label className="flex items-center gap-1.5 text-xs text-ink-soft">
          <span>Sort</span>
          <select value={newestFirst ? 'new' : 'title'} onChange={(e) => setNewestFirst(e.target.value === 'new')}
            className="h-8 rounded-full border border-line-strong bg-surface px-2.5 text-xs outline-none focus:border-brand">
            <option value="new">Newest first</option>
            <option value="title">Title</option>
          </select>
        </label>
      </Toolbar>
      <BusyNotice active={thinking} />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 text-xs font-medium text-ink-soft">Search gaps
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title or description"
            className="mt-1 h-9 w-full min-w-40 rounded-lg border border-line-strong bg-surface px-3 text-sm outline-none focus:border-brand" />
        </label>
        <label className="text-xs font-medium text-ink-soft">Gap type
          <select value={type} onChange={(e) => setType(e.target.value)} className="mt-1 block h-9 max-w-full rounded-lg border border-line-strong bg-surface px-2 text-sm outline-none focus:border-brand">
            <option value="all">All types</option>{[...new Set(all.map((g) => g.type))].sort().map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      </div>
      <p className="mb-3 text-sm text-ink-soft">These are candidates, not confirmed gaps. Read the quotes behind each one, then say whether it holds up.</p>
      <p role="status" className="mb-2 text-xs text-ink-faint">Showing {gaps.length} of {all.length} candidate gaps</p>
      {gaps.length === 0 && <div className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-soft">
        <p>{bundle!.loadErrors?.gaps ? 'Gap data is unavailable. Retry loading before reviewing gaps.' : all.length === 0 ? 'No research gaps yet. Compare the included papers, then find gaps. If none are found, the reason appears at the top of this tab.' : 'No gap in this group.'}</p>
        {all.length > 0 && <button type="button" onClick={() => { setQuery(''); setType('all'); setWhich('all') }} className="mt-2 font-medium text-brand underline">Clear filters</button>}
      </div>}

      {compact ? <>
        <div role="region" aria-label="Research gaps table" data-dock-focus tabIndex={0} className="overflow-x-auto rounded-xl border border-line bg-surface focus-visible:outline-2 focus-visible:outline-brand">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Candidate research gaps. Open a gap to inspect evidence and review it.</caption>
            <thead className="bg-sunken text-xs text-ink-soft"><tr><th scope="col" className="p-3">Research gap</th><th scope="col" className="p-3">Type</th><th scope="col" className="p-3">Status</th><th scope="col" className="p-3">Sources</th></tr></thead>
            <tbody>{gaps.map((g) => <tr key={g.id} className="border-t border-line align-top">
              <th scope="row" className="p-3 font-medium">
                <button type="button" aria-expanded={picked?.id === g.id}
                  aria-label={`${picked?.id === g.id ? 'Hide details' : 'View details'}: ${g.title}`}
                  onClick={() => setPickedId(picked?.id === g.id ? null : g.id)}
                  className="min-h-11 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-brand">
                  <span className={clsx('block', g.status === 'refuted' ? 'text-ink-faint line-through' : 'text-ink')}>{g.title}</span>
                  <span className="mt-1 block text-xs text-brand underline underline-offset-2">
                    {picked?.id === g.id ? 'Hide details' : 'View details'}
                  </span>
                </button>
              </th>
              <td className="p-3 text-ink-soft">{g.type}</td><td className="p-3"><GapStatusBadge status={g.status} /></td><td className="p-3 text-ink-soft">{g.verification?.papers.length ?? g.relatedPaperIds.length}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {picked && <div className="mt-3"><GapDetail key={picked.id} gap={picked} onAsk={onAsk} detailRef={detailRef} /></div>}
      </> : <div className={clsx(wide ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]' : 'space-y-2')}>
        <ul className="space-y-2" aria-label="Candidate gaps">
          {gaps.map((g, i) => {
            const on = picked?.id === g.id
            const paperCount = g.verification?.papers.length ?? g.relatedPaperIds.length
            const quoteCount = g.verification ? g.verification.papers.filter((p) => p.quote).length : g.links.length
            return (
              <li key={g.id} style={stagger(i)} className="card-in">
                <button type="button" aria-current={on} aria-expanded={!wide ? on : undefined} onClick={() => setPickedId(on && !wide ? null : g.id)}
                  className={clsx('group relative flex w-full items-start gap-3 overflow-hidden rounded-xl border bg-surface p-4 text-left transition-[border-color,box-shadow] duration-200',
                    on ? 'border-brand shadow-pop' : 'border-line hover:border-brand/40')}>
                  <span aria-hidden className={clsx('absolute inset-y-0 left-0 w-1 transition-colors', on ? 'bg-brand' : 'bg-transparent group-hover:bg-brand/40')} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="brand">{g.type}</Badge>
                      <GapStatusBadge status={g.status} />
                    </span>
                    <span className={clsx(H3, 'mt-2 block', g.status === 'refuted' && 'text-ink-faint line-through')}>{g.title}</span>
                    <span className="tabular mt-1.5 block text-xs text-ink-faint">{paperCount} {paperCount === 1 ? 'paper' : 'papers'} · {quoteCount} {quoteCount === 1 ? 'quote' : 'quotes'}</span>
                  </span>
                  <ChevronRight aria-hidden size={16} className={clsx('mt-1 shrink-0 text-ink-faint transition-transform', on && (wide ? 'text-brand' : 'rotate-90 text-brand'))} />
                </button>
                {!wide && on && <div className="mt-2"><GapDetail key={g.id} gap={g} onAsk={onAsk} /></div>}
              </li>
            )
          })}
        </ul>
        {wide && picked && <div className="min-w-0 lg:sticky lg:top-0"><GapDetail key={picked.id} gap={picked} onAsk={onAsk} /></div>}
      </div>}
      {next}
    </>
  )
}

function GapDetail({ gap: g, onAsk, detailRef }: { gap: Gap; onAsk: AskAboutGap; detailRef?: Ref<HTMLElement> }) {
  const { bundle, reviewGap, thinking } = useProject()
  const [busy, setBusy] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null)
  const origin = g.claimOrigin ?? g.links[0]?.claimKind
  const quote = new Map(bundle!.evidence.map((e) => [e.id, e]))
  const paperTitle = new Map(bundle!.papers.map((p) => [p.id, p.title]))
  const verdict = async (v: Parameters<typeof reviewGap>[1]) => {
    setBusy(true)
    setFeedback(null)
    try { await reviewGap(g.id, v); setFeedback({ error: false, text: 'Gap review saved.' }) }
    catch (e) { setFeedback({ error: true, text: describeError(e) }) } finally { setBusy(false) }
  }
  const verify = async () => {
    setVerifying(true)
    setFeedback(null)
    try { await onAsk(`Verify “${g.title}”`, g.id) }
    catch (e) { setFeedback({ error: true, text: describeError(e) }) }
    finally { setVerifying(false) }
  }
  return (
    <section ref={detailRef} tabIndex={detailRef ? -1 : undefined} aria-label={`Details: ${g.title}`}
      className="card-in min-w-0 break-words rounded-xl border border-line bg-surface p-4 focus-visible:outline-2 focus-visible:outline-brand">
      <h3 className={clsx(H3, 'text-base', g.status === 'refuted' && 'text-ink-faint line-through')}>{g.title}</h3>
      <button type="button" disabled={busy || thinking || verifying} onClick={() => void verify()}
        className="btn-aurora mt-3 min-h-11 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-50">
        {verifying ? 'Validating…' : 'Validate this gap'}
      </button>
      {verifying && <p role="status" className="mt-2 text-sm text-ink-soft">Searching for sources and checking the evidence…</p>}
      <p className="mt-2 text-xs text-ink-faint">This searches new sources for evidence for and against this gap. It can't prove that no one has studied it.</p>
      <p className="mt-1.5 text-sm text-ink-soft">{g.description}</p>
      <p className="mt-3 text-xs font-medium text-brand">{origin === 'explicit_limitation' ? 'Author-stated limitation' : origin === 'system_inference' ? 'AI-inferred opportunity · not a proven gap' : 'Claim origin not reported'}</p>
      {g.verificationBrief?.claim && <Block title="Claim to check"><p className="text-sm text-ink-soft">{g.verificationBrief.claim}</p></Block>}
      {g.verificationBrief?.scope && <Block title="Research scope"><dl className="space-y-1 text-sm text-ink-soft">
        {Object.entries(g.verificationBrief.scope).filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="inline font-medium">{readable(SCOPE_KEY, k)}: </dt><dd className="inline">{v}</dd></div>)}
      </dl></Block>}

      {g.reasoning && <Block title="Why the AI thinks so"><p className="text-sm text-ink-soft">{g.reasoning}</p></Block>}

      {g.verification && <M6Report report={g.verification} />}
      {!g.verification && Object.entries(RELATION).map(([relation, group]) => g.links.some((l) => l.relation === relation) && (
        <Block key={relation} title={`${group.label} · ${g.links.filter((l) => l.relation === relation).length} quotes`}>
          <ul className="space-y-2">
            {g.links.filter((l) => l.relation === relation).map((l) => {
              const e = quote.get(l.evidenceId)
              const rel = RELATION[l.relation]
              return (
                <li key={`${l.evidenceId}-${l.relation}`} className="rounded-lg border border-line bg-canvas px-3 py-2.5">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className={clsx('rounded-sm px-1.5 py-0.5 text-[0.7rem] font-medium', rel.cls)}>{rel.label}</span>
                    {e && paperTitle.get(e.paperId) && <span className="min-w-0 truncate text-xs text-ink-faint">{paperTitle.get(e.paperId)}</span>}
                  </span>
                  <q className="mt-1.5 block font-serif text-sm text-ink-soft">{e?.quote ?? 'Quote not available'}</q>
                  {l.explanation && <span className="mt-1 block text-xs text-ink-faint">{l.explanation}</span>}
                </li>
              )
            })}
          </ul>
        </Block>
      ))}

      {!!g.verificationBrief?.assumptions?.length && <Block title="Unverified assumptions"><ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
        {g.verificationBrief.assumptions.map((a) => <li key={a.id}>{a.statement}</li>)}
      </ul></Block>}

      {g.checks.length > 0 && (
        <Block title="Still to check">
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.checks.map((c) => <li key={c.id}>{c.label}</li>)}</ul>
        </Block>
      )}
      {g.questions.length > 0 && (
        <Block title="Possible research questions">
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.questions.map((q) => <li key={q}>{q}</li>)}</ul>
        </Block>
      )}
      {g.knownLimitations.length > 0 && (
        <Block title="Keep in mind">
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.knownLimitations.map((k) => <li key={k}>{k}</li>)}</ul>
        </Block>
      )}
      {!!g.verificationBrief?.refutationCriteria?.length && <Block title="What would challenge this gap?"><ul className="list-disc space-y-2 pl-5 text-sm text-ink-soft">
        {g.verificationBrief.refutationCriteria.map((c, i) => <li key={`${c.questionId}-${i}`}>{c.observation}<p className="mt-0.5 text-xs text-ink-faint">{[readable(EFFECT, c.effect), readable({}, c.scopeMatch)].filter(Boolean).join(' · ')}</p></li>)}
      </ul></Block>}

      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
        {([['evidence_supported', 'Supported'], ['refuted', 'Not supported']] as const).map(([v, label]) => (
          <button key={v} type="button" disabled={busy || thinking} aria-pressed={g.status === v} onClick={() => verdict(v)}
            className={clsx('inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-medium transition-[background-color,color,transform] duration-200 active:scale-95 disabled:opacity-50',
              g.status === v ? 'btn-aurora' : 'border border-line-strong text-ink-soft hover:border-brand hover:text-brand')}>
            {g.status === v && <Check aria-hidden size={14} strokeWidth={3} />}{label}
          </button>
        ))}
      </div>
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={clsx('mt-3 text-sm', feedback.error ? 'text-bad' : 'text-ok')}>{feedback.text}</p>}
    </section>
  )
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="mt-4"><p className={clsx(SECTION, 'mb-1.5')}>{title}</p>{children}</div>
}
