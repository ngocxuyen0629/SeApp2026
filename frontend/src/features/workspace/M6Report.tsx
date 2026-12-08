import type { Gap } from '@/types'
import { EvidenceCitation, evidenceSourceUrl } from './EvidenceCitation'

/** The AI's saved verdict in plain words. It is the AI's view only; the user's own verdict sets the gap status. */
const AI_VERDICT: Record<string, string> = {
  EVIDENCE_SUPPORTED: 'the evidence supports this gap',
  UNSUPPORTED: 'the evidence does not support this gap',
  CONTRADICTED: 'the evidence contradicts this gap',
  NEEDS_REVIEW: 'needs your review',
}
const STANCE: Record<string, string> = { SUPPORTING: 'Supports', CONTRADICTING: 'Challenges', CONTEXTUAL: 'Context' }

/** A known label for a code, else the code in sentence case with underscores as spaces. */
function words(map: Record<string, string>, code: string): string {
  const known = map[code.toUpperCase()]
  if (known) return known
  const text = code.replace(/_/g, ' ').trim().toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function M6Report({ report }: { report: NonNullable<Gap['verification']> }) {
  const scores = ['novelty', 'feasibility', 'impact'] as const
  return <section aria-label="Source check" className="mt-6 space-y-4 border-t border-line pt-5">
    <div>
      <h4 className="text-lg leading-snug font-semibold text-ink">Source check</h4>
      {report.status && <p className="mt-1 text-base leading-relaxed text-ink-soft">AI's view: {AI_VERDICT[report.status.toUpperCase()] ?? words({}, report.status).toLowerCase()}</p>}
    </div>
    {report.insufficientEvidence && <p className="rounded-lg bg-neutral-bg p-3 text-sm text-neutral">
      Insufficient evidence — this gap still needs review.
    </p>}
    <dl className="flex flex-wrap gap-2">
      {scores.map((key) => <div key={key} className="min-w-0 flex-1 basis-28 rounded-lg border border-line bg-canvas px-3 py-2">
        <dt className="text-sm font-medium text-ink-soft capitalize">{key}</dt>
        <dd className="tabular text-base font-semibold text-ink">{report[key]?.value == null ? 'Not assessed' : `${report[key]!.value}/5`}</dd>
      </div>)}
    </dl>
    {scores.some((key) => report[key]?.rationale) && <details className="max-w-prose text-sm leading-relaxed">
      <summary className="cursor-pointer rounded px-1 py-2 font-semibold text-brand hover:bg-sunken focus-visible:outline-2 focus-visible:outline-brand">Score explanations</summary>
      <dl className="mt-2 space-y-3 px-1">
        {scores.map((key) => report[key]?.rationale && <div key={key}>
          <dt className="font-medium capitalize">{key}</dt>
          <dd className="text-ink-soft">{report[key]?.rationale}</dd>
        </div>)}
      </dl>
    </details>}
    {report.papers.length > 0 ? <details className="rounded-xl border border-line">
      <summary className="cursor-pointer rounded-xl px-4 py-3 text-base font-semibold text-ink hover:bg-sunken focus-visible:outline-2 focus-visible:outline-brand">Sources checked · {report.papers.length}</summary>
      <ul className="divide-y divide-line px-4 pb-2">
         {report.papers.map((paper, index) => {
           const url = evidenceSourceUrl(paper.url) ?? (paper.doi ? `https://doi.org/${paper.doi}` : undefined)
           const id = paper.evidenceId ?? `${paper.externalId}-${index}`
           const location = paper.pdfPage ? `PDF p. ${paper.pdfPage}` : paper.location
           return <li key={id} className="flex flex-wrap items-baseline gap-x-3">
             <EvidenceCitation showTitle reference={{ label: id, title: paper.title, url, location, sectionUrl: paper.sectionUrl,
               quote: paper.quote, claim: location ? undefined : paper.claim }} />
             <p className="pb-1 text-xs text-ink-soft">{[paper.provider, paper.stance && words(STANCE, paper.stance), location].filter(Boolean).join(' · ')}</p>
          </li>
        })}
      </ul>
    </details> : <p className="text-sm text-ink-soft">No sources were checked.</p>}
  </section>
}
