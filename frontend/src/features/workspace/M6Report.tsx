import clsx from 'clsx'
import type { Gap } from '@/types'
import { SECTION } from './shared'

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
  return <section aria-label="Source check" className="mt-4 space-y-3 border-t border-line pt-3">
    <p className={SECTION}>Source check</p>
    {report.status && <p className="text-sm text-ink-soft">AI's view: {AI_VERDICT[report.status.toUpperCase()] ?? words({}, report.status).toLowerCase()}</p>}
    {report.insufficientEvidence && <p className="rounded-lg bg-neutral-bg p-3 text-sm text-neutral">
      Insufficient evidence — this gap still needs review.
    </p>}
    <dl className="space-y-2 text-sm">
      {(['novelty', 'feasibility', 'impact'] as const).map((key) => <div key={key}>
        <dt className="font-medium capitalize">{key}: {report[key]?.value == null ? 'Not assessed' : `${report[key]!.value}/5`}</dt>
        {report[key]?.rationale && <dd className="text-ink-soft">{report[key]!.rationale}</dd>}
      </div>)}
    </dl>
    <p className={SECTION}>Sources checked · {report.papers.length}</p>
    <ul className="space-y-3">
      {report.papers.map((paper, index) => {
        const url = paper.url && /^https?:\/\//i.test(paper.url) ? paper.url : paper.doi ? `https://doi.org/${paper.doi}` : undefined
        return <li key={paper.evidenceId ?? `${paper.externalId}-${index}`} className={clsx('rounded-xl border border-l-[3px] border-line bg-canvas p-3', /contradict|refut|counter/i.test(paper.stance) ? 'border-l-bad' : /support/i.test(paper.stance) ? 'border-l-ok' : 'border-l-line-strong')}>
          {url
            ? <a href={url} target="_blank" rel="noopener noreferrer" className="font-medium text-brand underline">{paper.title}</a>
            : <p className="font-medium text-ink">{paper.title}</p>}
          <p className="mt-1 text-xs text-ink-faint">{[paper.provider, paper.stance && words(STANCE, paper.stance), paper.pdfPage && `PDF p. ${paper.pdfPage}`].filter(Boolean).join(' · ')}</p>
          {paper.quote ? <blockquote className="mt-2 font-serif text-sm text-ink-soft">{paper.quote}</blockquote>
            : <p className="mt-2 text-xs text-ink-faint">No verified quote is available.</p>}
          {paper.claim && !paper.pdfPage && <p className="mt-2 text-sm text-ink-soft"><strong>AI assessment</strong> {paper.claim}</p>}
        </li>
      })}
    </ul>
  </section>
}
