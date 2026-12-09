import { Fragment, useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import clsx from 'clsx'
import { ArrowRight, CheckCheck, ChevronRight, CircleHelp, Lightbulb, Quote } from 'lucide-react'
import { describeError, getVerificationProgress, type ResultsTab } from '@/api/client'
import { Badge } from '@/components/ui'
import { GapStatusBadge } from '@/components/badges'
import { useProject } from '@/store/project'
import type { Gap } from '@/types'
import { AskButton, BusyNotice, Chips, H3, SECTION, Stat, StatRow, Toolbar, stagger } from './shared'
import { M6Report } from './M6Report'
import { AgentText } from './AgentText'
import { EvidenceCitation, EvidenceSourceLink } from './EvidenceCitation'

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

const RELATION = {
  supporting: { label: 'Supports', className: 'bg-ok-bg text-ok' },
  contradicting: { label: 'Contradicts', className: 'bg-bad-bg text-bad' },
  contextual: { label: 'Context', className: 'bg-neutral-bg text-neutral' },
}

/**
 * Candidate gaps as a list with the picked gap's reasoning, quotes and open questions beside it (or under it when the
 * sheet is narrow).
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

export function GapsPanel({ wide, onAsk, onNavigate, compact = false }: {
  wide: boolean; onAsk: AskAboutGap
  /** Switches the workspace view; given, the panel ends with its next step (Directions). */
  onNavigate?: (tab: ResultsTab) => void
  compact?: boolean
}) {
  const { bundle, thinking, refresh } = useProject()
  const all = bundle!.gaps
  const [which, setWhich] = useState<Which>('all')
  const [newestFirst, setNewestFirst] = useState(true)
  const [type, setType] = useState('all')
  const of = (g: Gap) => (g.status === 'evidence_supported' ? 'supported' : g.status === 'refuted' ? 'refuted' : 'review')
  const gaps = all.filter((g) => (which === 'all' || of(g) === which) && (type === 'all' || g.type === type))
    .sort((a, b) => (newestFirst ? b.updatedAt.localeCompare(a.updatedAt) : a.title.localeCompare(b.title)))
  const detailRef = useRef<HTMLElement>(null)
  const [pickedId, setPickedId] = useState<string | null>(compact ? null : all[0]?.id ?? null)
  // null means the user collapsed the open gap (only possible in the stacked layout, where the detail sits under it)
  const explicitlyPicked = gaps.find((g) => g.id === pickedId)
  const picked = explicitlyPicked ?? (wide ? gaps[0] : undefined)

  useEffect(() => {
    if (!compact || !pickedId) return
    detailRef.current?.focus({ preventScroll: true })
    detailRef.current?.scrollIntoView?.({ block: 'nearest' })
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
        <p className="mt-1 max-w-prose text-sm leading-relaxed text-ink-soft">These are candidates, not confirmed gaps. Open a gap to review the evidence.</p>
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
      {(all.length > 0 || !next) && <Toolbar action={<AskButton busy={thinking || (all.length === 0 && bundle!.analyses.length === 0)} onClick={() => onAsk('Show research gaps')}>{all.length ? 'Look for gaps again' : 'Find gaps'}</AskButton>}>
        {all.length > 0 && <>
          <Chips<Which> label="Show gaps" value={which} onChange={setWhich} options={[
            { id: 'all', label: 'All', count: all.length },
            { id: 'review', label: 'To review', count: open },
            { id: 'supported', label: 'Supported', count: supported },
            { id: 'refuted', label: 'Not supported', count: refuted },
          ]} />
          <select aria-label="Gap type" value={type} onChange={(e) => setType(e.target.value)}
            className="h-8 max-w-full rounded-full border border-line-strong bg-surface px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-brand">
            <option value="all">All types</option>{[...new Set(all.map((g) => g.type))].sort().map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <select aria-label="Sort gaps" value={newestFirst ? 'new' : 'title'} onChange={(e) => setNewestFirst(e.target.value === 'new')}
            className="h-8 max-w-full rounded-full border border-line-strong bg-surface px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-brand">
            <option value="new">Newest first</option>
            <option value="title">By title</option>
          </select>
        </>}
      </Toolbar>}
      <BusyNotice active={thinking} />
      {!compact && <p className="mb-3 text-sm text-ink-soft">These are candidates, not confirmed gaps. Open a gap to review the evidence.</p>}
      <p role="status" className={gaps.length > 0 && gaps.length < all.length ? 'mb-2 text-xs text-ink-faint' : 'sr-only'}>
        Showing {gaps.length} of {all.length} candidate gaps
      </p>
      {gaps.length === 0 && <div className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-soft">
        <p>{bundle!.loadErrors?.gaps ? 'Gap data is unavailable.' : all.length === 0 ? 'No research gaps yet.' : 'No gaps match these filters.'}</p>
        {all.length > 0 && <button type="button" onClick={() => { setType('all'); setWhich('all') }} className="mt-2 font-medium text-brand underline">Clear filters</button>}
      </div>}

      {gaps.length > 0 && (compact ?
        <div role="region" aria-label="Research gaps table" data-dock-focus tabIndex={0} className="@container overflow-x-auto rounded-xl border border-line bg-surface focus-visible:outline-2 focus-visible:outline-brand">
          <table className="w-full text-left text-sm @xl:table-fixed">
            <caption className="sr-only">Candidate research gaps. Open a gap to inspect its evidence.</caption>
            <thead className="bg-sunken text-sm text-ink-soft"><tr>
              <th scope="col" className="py-2.5 pr-4 pl-9 font-semibold">Research gap</th>
              <th scope="col" className="hidden w-36 px-3 py-2.5 font-semibold @xl:table-cell @3xl:w-1/5">Type</th>
              <th scope="col" className="hidden w-36 px-3 py-2.5 font-semibold @xl:table-cell @3xl:w-[18%]">Status</th>
              <th scope="col" className="hidden w-20 px-3 py-2.5 text-center font-semibold @xl:table-cell">Sources</th>
            </tr></thead>
            <tbody>{gaps.map((g) => {
              const on = picked?.id === g.id
              const sourceCount = g.verification?.papers.length ?? g.relatedPaperIds.length
              return <Fragment key={g.id}>
                <tr className={clsx('border-t border-line align-middle', on && 'bg-brand-soft/40')}>
                  <th scope="row" className="px-4 py-1">
                    <button type="button" aria-expanded={on}
                      aria-label={`${on ? 'Hide details' : 'View details'}: ${g.title}`}
                      onClick={() => setPickedId(on ? null : g.id)}
                      className={clsx('group flex min-h-11 w-full items-center gap-1.5 rounded-sm py-1 text-left text-sm leading-snug font-medium focus-visible:outline-2 focus-visible:outline-brand',
                        on ? 'text-brand' : 'text-ink hover:text-brand')}>
                      <ChevronRight aria-hidden size={14} className={clsx('shrink-0', on ? 'rotate-90' : 'text-ink-soft')} />
                      <span className="[overflow-wrap:anywhere] group-hover:underline group-hover:underline-offset-2">{g.title}</span>
                    </button>
                    <div className="mb-1.5 ml-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-ink-soft @xl:hidden">
                      <GapStatusBadge status={g.status} />
                      <span>{g.type} · {sourceCount} {sourceCount === 1 ? 'source' : 'sources'}</span>
                    </div>
                  </th>
                  <td className="hidden px-3 py-2 text-ink-soft @xl:table-cell">{g.type}</td>
                  <td className="hidden px-3 py-2 @xl:table-cell"><GapStatusBadge status={g.status} /></td>
                  <td className="tabular hidden px-3 py-2 text-center text-ink-soft @xl:table-cell">{sourceCount}</td>
                </tr>
                {on && <tr className="border-t border-line">
                  <td colSpan={4} className="p-0">
                    <GapDetail gap={g} onAsk={onAsk} detailRef={detailRef} />
                  </td>
                </tr>}
              </Fragment>
            })}</tbody>
          </table>
        </div>
      : <div className={clsx(wide ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]' : 'space-y-2')}>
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
      </div>)}
      {next}
    </>
  )
}

const VERIFICATION_PROGRESS: Record<string, string> = {
  finding_pdf: 'Looking for an open-access PDF…',
  downloading_pdf: 'Downloading the PDF…',
  reading_html: 'Checking evidence in the HTML full text…',
  slow_pdf: 'Still downloading the PDF. The source is responding slowly…',
  reading_pdf: 'PDF downloaded. Checking the evidence…',
}

function GapDetail({ gap: g, onAsk, detailRef }: { gap: Gap; onAsk: AskAboutGap; detailRef?: Ref<HTMLElement> }) {
  const { bundle, thinking } = useProject()
  const projectId = bundle?.project?.id
  const [verifying, setVerifying] = useState(false)
  const [phase, setPhase] = useState('')
  const [verificationError, setVerificationError] = useState<string | null>(null)
  useEffect(() => {
    if (!verifying || !projectId) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const result = await getVerificationProgress(projectId, g.id)
        if (active) setPhase(result?.phase ?? '')
      } catch {
        if (active) setPhase('')
      } finally {
        if (active) timer = setTimeout(poll, 2000)
      }
    }
    timer = setTimeout(poll, 1500)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [verifying, projectId, g.id])
  const origin = g.claimOrigin ?? g.links[0]?.claimKind
  const brief = g.verificationBrief
  const hasResearchDetails = brief?.scope || brief?.assumptions?.length || brief?.refutationCriteria?.length
    || g.reasoning || g.checks.length || g.questions.length || g.knownLimitations.length
  const quote = new Map(bundle!.evidence.map((e) => [e.id, e]))
  const papers = new Map(bundle!.papers.map((p) => [p.id, p]))
  const evidenceGroups = new Map<string, Gap['links']>()
  if (!g.verification) {
    for (const relation of Object.keys(RELATION)) {
      for (const link of g.links.filter((item) => item.relation === relation)) {
        const paperId = quote.get(link.evidenceId)?.paperId
        const key = paperId ? `${relation}:paper:${paperId}` : `${relation}:quote:${link.evidenceId}`
        const group = evidenceGroups.get(key)
        if (group) group.push(link)
        else evidenceGroups.set(key, [link])
      }
    }
  }
  const verify = async () => {
    setVerifying(true)
    setPhase('')
    setVerificationError(null)
    try { await onAsk(`Verify “${g.title}”`, g.id) }
    catch (e) { setVerificationError(describeError(e)) }
    finally { setVerifying(false) }
  }
  return (
    <section ref={detailRef} tabIndex={detailRef ? -1 : undefined} aria-label={`Details: ${g.title}`}
      className={clsx('card-in min-w-0 break-words p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand sm:p-6',
        !detailRef && 'rounded-2xl border border-line bg-surface')}>
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-96">
          <p className="mb-2 text-sm font-medium leading-snug text-brand">{origin === 'explicit_limitation' ? 'Author-stated limitation' : origin === 'system_inference' ? 'AI-inferred opportunity · not a proven gap' : 'Claim origin not reported'}</p>
          <h3 className={clsx(H3, detailRef ? 'sr-only' : 'max-w-prose text-balance text-ink')}>{g.title}</h3>
          <p className={clsx('max-w-prose text-base leading-relaxed text-ink-soft', detailRef ? 'sm:text-sm' : 'mt-2')}>{g.description}</p>
        </div>
        <div className="max-w-56">
          <button type="button" disabled={thinking || verifying} onClick={() => void verify()}
            className="btn-aurora min-h-11 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-50">
            {verifying ? 'Validating…' : 'Validate this gap'}
          </button>
          <p className="mt-2 text-sm leading-snug text-ink-soft">Checks new sources and may read an open-access PDF. It can’t prove that no study exists.</p>
          {verifying && <p role="status" className="mt-2 text-sm text-ink-soft">{VERIFICATION_PROGRESS[phase] ?? 'Searching for sources and checking the evidence…'}</p>}
          {verificationError && <p role="alert" className="mt-2 text-sm text-bad">{verificationError}</p>}
        </div>
      </header>
       {brief?.claim && <div className="mt-5">
         <h4 className="text-sm font-semibold text-ink">Claim to check</h4>
         <div className="mt-1 max-w-prose text-base text-ink sm:text-sm"><AgentText text={brief.claim} /></div>
      </div>}

      {g.verification && <M6Report report={g.verification} />}
      {evidenceGroups.size > 0 && <Block title="Evidence">
         <ul className="divide-y divide-line">
          {[...evidenceGroups].map(([key, links]) => {
            const first = links[0]
            const evidence = quote.get(first.evidenceId)
             const paper = evidence && papers.get(evidence.paperId)
             const title = paper?.title ?? 'Source details'
             const url = paper?.url || (paper?.doi ? `https://doi.org/${paper.doi}` : undefined)
            const relation = RELATION[first.relation]
            return (
               <li key={key} className="flex flex-wrap items-baseline gap-x-2">
                 <span className={clsx('rounded-full px-2 py-0.5 text-xs font-semibold', relation.className)}>{relation.label}</span>
                 <EvidenceCitation showTitle reference={{ label: first.evidenceId, title, url }}>
                   <div className="mt-2 divide-y divide-line">
                     {links.map((link, index) => {
                       const excerpt = quote.get(link.evidenceId)
                       return <div key={link.evidenceId} className="py-2 first:pt-0 last:pb-0">
                          <strong>{links.length === 1 ? 'Exact quote' : `Quote ${index + 1}`}</strong>
                          {excerpt?.location && <p className="text-xs">Location: {excerpt.location}</p>}
                           {(excerpt?.sectionUrl || excerpt?.sourceUrl?.startsWith('/projects/')) && <EvidenceSourceLink
                             source={excerpt.sourceUrl} sectionUrl={excerpt.sectionUrl} location={excerpt.location} className="text-brand underline underline-offset-2" />}
                          <q className="mt-1 block text-ink">{excerpt?.quote || 'Quote not available'}</q>
                         {link.explanation && <div className="mt-2"><strong>AI assessment</strong><AgentText text={link.explanation} /></div>}
                       </div>
                     })}
                   </div>
                 </EvidenceCitation>
              </li>
            )
          })}
        </ul>
      </Block>}

      {!!hasResearchDetails && <details className="mt-6 rounded-xl border border-line">
        <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold text-ink hover:bg-sunken focus-visible:outline-2 focus-visible:outline-brand">Research details and limitations</summary>
        <div className="px-4 pb-4">
          {g.reasoning && <Block title="Why the AI thinks so"><div className="max-w-prose text-sm text-ink-soft"><AgentText text={g.reasoning} /></div></Block>}
          {brief?.scope && <Block title="Research scope"><dl className="space-y-1 text-sm text-ink-soft">
            {Object.entries(brief.scope).filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="inline font-medium">{readable(SCOPE_KEY, k)}: </dt><dd className="inline">{v}</dd></div>)}
          </dl></Block>}
          {!!brief?.assumptions?.length && <Block title="Unverified assumptions"><ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
            {brief.assumptions.map((a) => <li key={a.id}><AgentText text={a.statement} /></li>)}
          </ul></Block>}
          {g.checks.length > 0 && <Block title="Still to check">
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.checks.map((c) => <li key={c.id}><AgentText text={c.label} /></li>)}</ul>
          </Block>}
          {g.questions.length > 0 && <Block title="Possible research questions">
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.questions.map((q) => <li key={q}><AgentText text={q} /></li>)}</ul>
          </Block>}
          {g.knownLimitations.length > 0 && <Block title="Keep in mind">
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.knownLimitations.map((k) => <li key={k}><AgentText text={k} /></li>)}</ul>
          </Block>}
          {!!brief?.refutationCriteria?.length && <Block title="What would challenge this gap?"><ul className="list-disc space-y-2 pl-5 text-sm text-ink-soft">
            {brief.refutationCriteria.map((c, i) => <li key={`${c.questionId}-${i}`}><AgentText text={c.observation} /><p className="mt-0.5 text-xs text-ink-faint">{[readable(EFFECT, c.effect), readable({}, c.scopeMatch)].filter(Boolean).join(' · ')}</p></li>)}
          </ul></Block>}
        </div>
      </details>}
    </section>
  )
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="mt-5">
    <h4 className="mb-2 text-sm font-semibold text-ink">{title}</h4>
    <div className="[&_dl]:max-w-prose [&_p]:max-w-prose [&_ul]:leading-relaxed [&_p]:leading-relaxed [&_ul.list-disc]:max-w-prose">{children}</div>
  </div>
}
