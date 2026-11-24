import clsx from 'clsx'
import type { Gap } from '@/types'
import { SECTION } from './shared'

export function M6Report({ report }: { report: NonNullable<Gap['verification']> }) {
  return <section aria-label="Saved gap verification" className="mt-4 space-y-3 border-t border-line pt-3">
    <p className={SECTION}>M6 · Saved verification</p>
    <p className="text-sm text-ink-soft">Saved AI verdict: {report.status?.toLowerCase().replaceAll('_', ' ')}</p>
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
          <p className="mt-1 text-xs text-ink-faint">{paper.provider} · {paper.stance.toLowerCase()}</p>
          {paper.quote ? <blockquote className="mt-2 font-serif text-sm text-ink-soft">{paper.quote}</blockquote>
            : <p className="mt-2 text-xs text-ink-faint">No verified abstract quote is available.</p>}
          {paper.claim && <p className="mt-2 text-sm text-ink-soft"><strong>AI assessment</strong> {paper.claim}</p>}
        </li>
      })}
    </ul>
  </section>
}
