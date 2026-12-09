import type { EvidenceReference, Gap } from '@/types'
import { AgentText } from './AgentText'
import { EvidenceCitation } from './EvidenceCitation'

const AI_VERDICT: Record<string, string> = {
  EVIDENCE_SUPPORTED: 'Supported',
  UNSUPPORTED: 'Not supported',
  CONTRADICTED: 'Contradicted',
  NEEDS_REVIEW: 'Inconclusive',
}
const STANCE: Record<string, string> = { SUPPORTING: 'Supports', CONTRADICTING: 'Challenges', CONTEXTUAL: 'Context' }

/** A known label for a code, else the code in sentence case with underscores as spaces. */
function words(map: Record<string, string>, code: string): string {
  const known = map[code.toUpperCase()]
  if (known) return known
  const text = code.replace(/_/g, ' ').trim().toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

type Verification = NonNullable<Gap['verification']>

export function validationCitation(paper: Verification['papers'][number], index: number): EvidenceReference {
  return { label: `S${index + 1}`, title: paper.title, quote: paper.quote, evidenceId: paper.evidenceId,
    url: paper.url || (paper.doi ? `https://doi.org/${paper.doi}` : undefined), sectionUrl: paper.sectionUrl,
    location: paper.pdfPage ? `PDF p. ${paper.pdfPage}` : paper.location }
}

export function M6Report({ report }: { report: Verification }) {
  const verdict = report.insufficientEvidence ? 'Inconclusive' : words(AI_VERDICT, report.status || 'NEEDS_REVIEW')
  const count = report.papers.length
  return <details className="border-t border-line">
    <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-medium text-ink hover:text-brand focus-visible:outline-2 focus-visible:outline-brand">
      <span>Validation sources</span>{' '}
      <span className="text-xs font-normal tracking-tight text-ink-soft">{`· ${verdict} · ${count} ${count === 1 ? 'source' : 'sources'}`}</span>
    </summary>
    {report.insufficientEvidence && <p className="pb-2 text-sm text-ink-soft">Insufficient evidence to confirm this gap.</p>}
    {count === 0 ? <p className="pb-3 text-sm text-ink-soft">No sources were checked in this validation.</p> :
      <ul className="divide-y divide-line pb-2">
        {report.papers.map((paper, index) => <li key={paper.evidenceId ?? `${paper.externalId}-${index}`} className="py-3">
          <p className="text-sm font-medium text-ink">{paper.title}</p>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-ink-soft">
            {paper.claim && paper.claim.trim() !== paper.quote?.trim() && <div className="min-w-0 max-w-prose"><AgentText text={paper.claim} /></div>}
            <span className="text-xs">{paper.stance && words(STANCE, paper.stance)}</span>
            <EvidenceCitation reference={validationCitation(paper, index)} />
          </div>
        </li>)}
      </ul>}
  </details>
}
