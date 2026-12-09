import { useEffect, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { ArrowRight, CheckCheck, ChevronRight, CircleHelp, Lightbulb, Quote } from 'lucide-react'
import { describeError, getVerificationProgress, loadMissingEvidence, type ResultsTab } from '@/api/client'
import { Badge } from '@/components/ui'
import { GapStatusBadge } from '@/components/badges'
import { useProject } from '@/store/project'
import type { Evidence, EvidenceReference, Gap } from '@/types'
import { AskButton, BusyNotice, Chips, H3, Stat, StatRow, Toolbar, stagger } from './shared'
import { M6Report, validationCitation } from './M6Report'
import { AgentText } from './AgentText'
import { AiAssessment } from './AiAssessment'
import { EvidenceCitation } from './EvidenceCitation'

/** Plain words for the AI's refutation-criteria effects and scope keys; unknown codes fall back to sentence case. */
const EFFECT: Record<string, string> = { REFUTE: 'Would refute the gap', NARROW: 'Would narrow the gap', WEAKEN: 'Would weaken the gap' }
const SCOPE_KEY: Record<string, string> = {
  problem: 'Problem', population: 'Population', context: 'Context', method: 'Method', dataset: 'Dataset', outcome: 'Outcome',
}
const RELATION = { supporting: 'Supports this claim', contradicting: 'Challenges this claim', contextual: 'Context' }
/** A known label for a code, else the code in sentence case (underscores as spaces). Free text with spaces is kept. */
function readable(map: Record<string, string>, key: string | null | undefined): string {
  if (!key) return ''
  const known = map[key] ?? map[key.toUpperCase()] ?? map[key.toLowerCase()]
  if (known) return known
  if (/\s/.test(key.trim())) return key
  const text = key.replace(/[_-]+/g, ' ').trim().toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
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
  const [pickedId, setPickedId] = useState<string | null>(compact ? null : all[0]?.id ?? null)
  // null means the user collapsed the open gap (only possible in the stacked layout, where the detail sits under it)
  const explicitlyPicked = gaps.find((g) => g.id === pickedId)
  const picked = explicitlyPicked ?? (wide ? gaps[0] : undefined)

  const supported = all.filter((g) => g.status === 'evidence_supported').length
  const refuted = all.filter((g) => g.status === 'refuted').length
  const open = all.length - supported - refuted
  const filters = <>
    <Chips<Which> label="Show gaps" value={which} onChange={setWhich} options={[
      { id: 'all', label: 'All', count: all.length },
      { id: 'review', label: 'To review', count: open },
      { id: 'supported', label: 'Supported', count: supported },
      { id: 'refuted', label: 'Not supported', count: refuted },
    ]} />
    <select aria-label="Gap type" value={type} onChange={(e) => setType(e.target.value)}
      className="h-9 max-w-full rounded-lg border border-line-strong bg-surface px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-brand">
      <option value="all">All types</option>{[...new Set(all.map((g) => g.type))].sort().map((t) => <option key={t} value={t}>{t}</option>)}
    </select>
    <select aria-label="Sort gaps" value={newestFirst ? 'new' : 'title'} onChange={(e) => setNewestFirst(e.target.value === 'new')}
      className="h-9 max-w-full rounded-lg border border-line-strong bg-surface px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-brand">
      <option value="new">Newest first</option>
      <option value="title">By title</option>
    </select>
  </>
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
    <div>
      {compact && <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-sans text-lg font-semibold tracking-normal text-ink">Gaps{all.length > 0 && <span className="ml-2 text-sm font-normal text-ink-soft">{all.length}</span>}</h2>
        {all.length > 0 && <button type="button" disabled={thinking} onClick={() => void onAsk('Show research gaps')}
          className="min-h-10 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50">Look for gaps again</button>}
      </header>}
      {!compact && <><header className="tab-hero mb-4">
        <h2 className="font-sans text-xl font-semibold tracking-normal text-ink">Gaps</h2>
      </header>
      <StatRow>
        <Stat icon={Lightbulb} label="Total gaps" value={all.length} hint={`${all.filter((g) => (g.claimOrigin ?? g.links[0]?.claimKind) === 'system_inference').length} AI-inferred`} tone="brand" />
        <Stat icon={Quote} label="Linked quotes" value={all.reduce((n, g) => n + g.links.length, 0)} hint="From the compared papers" />
        <Stat icon={CircleHelp} label="Needs verification" value={all.filter((g) => g.status === 'needs_verification').length} tone="warn" hint="Validate to check new sources" />
        <Stat icon={CheckCheck} label="Reviewed by you" value={supported + refuted} tone="ok" hint={`${supported} supported · ${refuted} not`} />
      </StatRow></>}
      {bundle!.loadErrors?.gaps && <div role="alert" className="mb-3 rounded-xl border border-bad/30 bg-bad-bg p-3 text-sm text-bad">Research gaps could not be loaded{bundle!.loadErrors.gapsReason ? `: ${bundle!.loadErrors.gapsReason}` : ''}. This does not mean the project has no gaps. <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading gaps</button></div>}
      {bundle!.loadErrors?.verification && <div role="alert" className="mb-3 rounded-xl border border-bad/30 bg-bad-bg p-3 text-sm text-bad">Saved source checks could not be loaded. <button type="button" onClick={() => void refresh()} className="font-semibold underline">Retry loading source checks</button></div>}
      {!compact && (all.length > 0 || !next) && <Toolbar action={<AskButton busy={thinking || (all.length === 0 && bundle!.analyses.length === 0)} onClick={() => onAsk('Show research gaps')}>{all.length ? 'Look for gaps again' : 'Find gaps'}</AskButton>}>
        {all.length > 0 && filters}
      </Toolbar>}
      <BusyNotice active={thinking} />
      <p role="status" className={gaps.length > 0 && gaps.length < all.length ? 'mb-2 text-xs text-ink-faint' : 'sr-only'}>
        Showing {gaps.length} of {all.length} candidate gaps
      </p>
      {gaps.length === 0 && <div className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-soft">
        <p>{bundle!.loadErrors?.gaps ? 'Gap data is unavailable.' : all.length === 0 ? 'No research gaps yet.' : 'No gaps match these filters.'}</p>
        {all.length > 0 && <button type="button" onClick={() => { setType('all'); setWhich('all') }} className="mt-2 font-medium text-brand underline">Clear filters</button>}
      </div>}

      {compact && all.length > 0 && (
          <section aria-label="Gap list" className="min-w-0 rounded-xl border border-line bg-surface">
            <details className="border-b border-line px-3">
              <summary className="min-h-10 cursor-pointer rounded-md py-2.5 text-xs font-medium text-ink-soft focus-visible:outline-2 focus-visible:outline-brand">
                Filters{(which !== 'all' || type !== 'all' || !newestFirst) && ' · active'}
              </summary>
              <div className="flex flex-wrap items-start gap-2 pb-3">{filters}</div>
            </details>
            <ul aria-label="Candidate gaps" className="divide-y divide-line">
              {gaps.map((g) => {
                const on = picked?.id === g.id
                const detailId = `gap-details-${g.id}`
                return <li key={g.id}>
                  <button type="button" aria-expanded={on} aria-controls={on ? detailId : undefined}
                    aria-label={g.title} onClick={() => setPickedId(on ? null : g.id)}
                    className={clsx('flex min-h-11 w-full items-start gap-2 px-3 py-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
                      on ? 'bg-brand-soft text-brand' : 'text-ink hover:bg-sunken')}>
                    <ChevronRight aria-hidden size={15} className={clsx('mt-0.5 shrink-0', on && 'rotate-90')} />
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-semibold leading-snug">{g.title}</span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft">
                        <span>{g.type}</span><GapStatusBadge status={g.status} />
                      </span>
                    </span>
                  </button>
                  {on && <GapDetail id={detailId} gap={g} onAsk={onAsk} />}
                </li>
              })}
            </ul>
          </section>
      )}
      {!compact && gaps.length > 0 && <div className={clsx(wide ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]' : 'space-y-2')}>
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
    </div>
  )
}

const VERIFICATION_PROGRESS: Record<string, string> = {
  finding_pdf: 'Looking for an open-access PDF…',
  downloading_pdf: 'Downloading the PDF…',
  reading_html: 'Checking evidence in the HTML full text…',
  slow_pdf: 'Still downloading the PDF. The source is responding slowly…',
  reading_pdf: 'PDF downloaded. Checking the evidence…',
}

function GapDetail({ id, gap: g, onAsk }: { id?: string; gap: Gap; onAsk: AskAboutGap }) {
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
    || g.verification || g.checks.length || g.questions.length || g.knownLimitations.length
  const localEvidence = bundle!.evidence
  const [extra, setExtra] = useState<Evidence[]>([])
  const checkedIds = new Set(g.verification?.papers.map((paper) => paper.evidenceId))
  const links = g.links.filter((link) => !checkedIds.has(link.evidenceId))
  const needsEvidence = links.some((link) => !localEvidence.some((e) => e.id === link.evidenceId))
  useEffect(() => {
    if (!projectId || !needsEvidence) return
    let live = true
    loadMissingEvidence(projectId, localEvidence.map(({ id }) => id))
      .then((items) => { if (live) setExtra(items) })
      .catch(() => { if (live) setExtra([]) })
    return () => { live = false }
  }, [projectId, needsEvidence, localEvidence])
  const quote = new Map([...extra, ...localEvidence].map((e) => [e.id, e]))
  const papers = new Map(bundle!.papers.map((p) => [p.id, p]))
  const linkedEvidence = links.map((link, index) => {
    const evidence = quote.get(link.evidenceId)
    const paper = evidence && papers.get(evidence.paperId)
    const reference: EvidenceReference | undefined = evidence && {
      label: `E${index + 1}`, evidenceId: evidence.id,
      title: paper?.title ?? evidence.external?.title ?? 'Source details unavailable',
      url: evidence.sourceUrl || evidence.external?.url || paper?.url || (paper?.doi ? `https://doi.org/${paper.doi}` : undefined),
      quote: evidence.quote, location: evidence.location, sectionUrl: evidence.sectionUrl,
    }
    return { link, evidence, paper, reference }
  })
  const references = new Map<string, EvidenceReference>()
  const anchors = g.verification ? g.verification.citationAnchors : brief?.citationAnchors
  if (anchors?.length) {
    for (const reference of [...linkedEvidence.map((row) => row.reference), ...(g.verification?.papers ?? []).map(validationCitation)]) {
      if (reference?.evidenceId && reference.quote && !references.has(reference.evidenceId)) {
        references.set(reference.evidenceId, reference)
      }
    }
  }
  const citedText = (text: string) => {
    const insertions = new Map<number, Set<EvidenceReference>>()
    for (const anchor of anchors ?? []) {
      const start = text.indexOf(anchor.text)
      if (!anchor.text || start < 0 || start !== text.lastIndexOf(anchor.text)) continue
      const end = start + anchor.text.length
      const citations = insertions.get(end) ?? new Set<EvidenceReference>()
      for (const id of anchor.evidenceIds) {
        const reference = references.get(id)
        if (reference) citations.add(reference)
      }
      if (citations.size) insertions.set(end, citations)
    }
    let markdown = text
    const used = new Set<EvidenceReference>()
    for (const [end, citations] of [...insertions].sort(([a], [b]) => b - a)) {
      citations.forEach((citation) => used.add(citation))
      const markers = [...citations].map(({ label }) => `[[${label}]](#report-evidence-${label})`).join(' ')
      markdown = `${markdown.slice(0, end)} ${markers}${markdown.slice(end)}`
    }
    return <AgentText text={markdown} evidenceReferences={used.size ? [...used] : undefined} />
  }
  const evidenceSections = [
    { label: 'Compared papers', rows: linkedEvidence.filter(({ paper }) => paper) },
    { label: 'Other linked evidence', rows: linkedEvidence.filter(({ paper }) => !paper) },
  ]
  const verify = async () => {
    setVerifying(true)
    setPhase('')
    setVerificationError(null)
    try { await onAsk(`Verify “${g.title}”`, g.id) }
    catch (e) { setVerificationError(describeError(e)) }
    finally { setVerifying(false) }
  }
  return (
    <section id={id} aria-label={`Details: ${g.title}`}
      className={clsx('min-w-0 break-words bg-surface p-4 sm:p-5', id ? 'border-t border-line' : 'rounded-xl border border-line')}>
      <header className="flex flex-wrap items-start justify-between gap-x-5 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h3 className="max-w-prose font-sans text-xl font-semibold leading-snug tracking-normal text-ink">{g.title}</h3>
          <p className="mt-1 text-xs text-ink-soft">{origin === 'explicit_limitation' ? 'Author-stated limitation' : origin === 'system_inference' ? 'AI-inferred opportunity · not a proven gap' : 'Claim origin not reported'}</p>
        </div>
        <div className="max-w-56">
          <button type="button" disabled={thinking || verifying} onClick={() => void verify()}
            className={clsx('inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50',
              g.verification ? 'border border-line text-brand hover:bg-brand-soft' : 'btn-aurora')}>
            {verifying ? 'Validating…' : g.verification ? 'Revalidate this gap' : 'Validate this gap'}
          </button>
          {verifying && <p role="status" className="mt-2 text-sm text-ink-soft">{VERIFICATION_PROGRESS[phase] ?? 'Searching for sources and checking the evidence…'}</p>}
          {verificationError && <p role="alert" className="mt-2 text-sm text-bad">{verificationError}</p>}
        </div>
      </header>
      <p className="mt-3 max-w-prose text-sm leading-relaxed text-ink-soft">{g.description}</p>
      {brief?.claim && <div className="mt-4">
        <h4 className="text-sm font-semibold text-ink">Claim to check</h4>
        <div className="mt-1 max-w-prose text-base text-ink sm:text-sm"><AgentText text={brief.claim} /></div>
      </div>}
       {(g.reasoning || g.verification) && <div className="mt-5">
        {g.reasoning && <details className="border-t border-line">
          <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-medium text-ink hover:text-brand focus-visible:outline-2 focus-visible:outline-brand">Why the AI thinks so</summary>
          <div className="max-w-prose pb-3 text-sm text-ink-soft">{citedText(g.reasoning)}</div>
        </details>}
         {g.verification && <M6Report report={g.verification} />}
       </div>}

      {links.length > 0 && <section aria-label="Linked evidence" className="divide-y divide-line border-t border-line">
        {evidenceSections.map(({ label, rows }) => {
          if (!rows.length) return null
          const groups = new Map<string, typeof rows>()
          for (const row of rows) {
            const key = row.paper?.id ?? row.evidence?.external?.url ?? row.evidence?.external?.title ?? row.link.evidenceId
            const group = groups.get(key)
            if (group) group.push(row)
            else groups.set(key, [row])
          }
          return <details key={label} open={!g.verification}>
            <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-medium text-ink hover:text-brand focus-visible:outline-2 focus-visible:outline-brand">
              {label} · {rows.length} {rows.length === 1 ? 'excerpt' : 'excerpts'}
            </summary>
            <div className="divide-y divide-line pb-2">
              {[...groups].map(([id, group]) => {
                const first = group[0]
                const title = first.paper?.title ?? first.evidence?.external?.title ?? 'Source details unavailable'
                return <div key={id} className="py-3">
                  <p className="font-medium text-ink">{title}</p>
                   <ul className="@container mt-2 max-w-5xl space-y-3 text-sm text-ink-soft">
                     {group.map(({ reference, link }) => (
                       <li key={`${link.evidenceId}:${link.relation}`}
                         className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-start gap-x-2 @xl:grid-cols-[3.5rem_minmax(0,1fr)_9rem] @xl:gap-x-3">
                         <div className="leading-6">{reference && <EvidenceCitation reference={reference} />}</div>
                         <div className="min-w-0"><AgentText text={link.explanation || 'Linked excerpt'} /></div>
                         <span className="col-start-2 text-xs leading-6 @xl:col-start-3"
                           title="Evidence relationship as recorded in the gap">{RELATION[link.relation]}</span>
                       </li>
                     ))}
                  </ul>
                </div>
              })}
            </div>
          </details>
        })}
      </section>}

      {!!hasResearchDetails && <details className="border-t border-line">
        <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-medium text-ink hover:text-brand focus-visible:outline-2 focus-visible:outline-brand">Research details and limitations</summary>
        <div className="pb-4">
          {g.knownLimitations.length > 0 && <Block title="Keep in mind">
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.knownLimitations.map((k) => <li key={k}>{citedText(k)}</li>)}</ul>
          </Block>}
          {g.verification && <div className="mt-3"><AiAssessment scores={g.verification} /></div>}
          {brief?.scope && <Block title="Research scope"><dl className="space-y-1 text-sm text-ink-soft">
            {Object.entries(brief.scope).filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="inline font-medium">{readable(SCOPE_KEY, k)}: </dt><dd className="inline">{v}</dd></div>)}
          </dl></Block>}
          {!!brief?.assumptions?.length && <Block title="Unverified assumptions"><ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
            {brief.assumptions.map((a) => <li key={a.id}><AgentText text={a.statement} /></li>)}
          </ul></Block>}
           {g.questions.length > 0 && <Block title="Possible research questions">
             <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.questions.map((q) => <li key={q}><AgentText text={q} /></li>)}</ul>
           </Block>}
           {(g.checks.length > 0 || !!brief?.refutationCriteria?.length) && <details className="mt-4 border-t border-line">
             <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-medium text-ink hover:text-brand focus-visible:outline-2 focus-visible:outline-brand">Gap discovery checklist</summary>
             {g.checks.length > 0 && <Block title={g.verification ? 'Checks proposed during discovery' : 'Still to check'}>
               <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">{g.checks.map((c) => <li key={c.id}><AgentText text={c.label} /></li>)}</ul>
             </Block>}
             {!!brief?.refutationCriteria?.length && <Block title="What would challenge this gap?"><ul className="list-disc space-y-2 pl-5 text-sm text-ink-soft">
               {brief.refutationCriteria.map((c, i) => <li key={`${c.questionId}-${i}`}><AgentText text={c.observation} /><p className="mt-0.5 text-xs text-ink-faint">{[readable(EFFECT, c.effect), readable({}, c.scopeMatch)].filter(Boolean).join(' · ')}</p></li>)}
             </ul></Block>}
           </details>}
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
