import { useId } from 'react'
import { ExternalLink } from 'lucide-react'
import type { BenchmarkEvidence, BenchmarkMeasurement, BenchmarkObservation } from '@/api/client'
import { Badge } from '@/components/ui'
import { BenchmarkScoreChart, formatScore } from './BenchmarkScoreChart'

function comparisonGroups(rows: BenchmarkMeasurement[]) {
  const groups = new Map<string, BenchmarkMeasurement[]>()
  for (const row of rows) {
    const key = JSON.stringify([row.metric.trim().toLowerCase(), row.split.trim().toLowerCase(),
      row.protocol.trim().toLowerCase(), row.unit, row.direction])
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return [...groups.values()].map((rows) => rows.sort((a, b) =>
    (Number(a.score) - Number(b.score)) * (a.direction === 'lower' ? 1 : -1)))
}

const sourceClass = 'inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand'

export function BenchmarkEvidencePanel({ evidence, reviewReasons = [], onOpenPdf }: {
  evidence: BenchmarkEvidence
  reviewReasons?: string[]
  onOpenPdf?: (page?: number) => void
}) {
  const heading = useId()
  const groups = comparisonGroups(evidence.results)
  const provisional = evidence.visual_observations ?? []
  const source = (row: BenchmarkObservation) => {
    const page = row.page && row.page > 0 ? row.page : undefined
    const label = `Open source for ${row.model}${page ? `, page ${page}` : ''}`
    const content = <>{page ? `Page ${page}` : 'Source'}<ExternalLink aria-hidden size={12} /></>
    if (onOpenPdf) return <button type="button" className={sourceClass} aria-label={label} onClick={() => onOpenPdf(page)}>{content}</button>
    if (!/^https?:\/\//i.test(row.source_url)) return null
    const url = page ? `${row.source_url.split('#')[0]}#page=${page}` : row.source_url
    return <a href={url} target="_blank" rel="noreferrer" className={sourceClass} aria-label={label}>{content}</a>
  }
  const scope = evidence.ranking_scope === 'leaderboard'
    ? 'Public leaderboard'
    : evidence.ranking_scope === 'all_windows' ? 'All search periods' : 'Latest search period'
  return (
    <section aria-labelledby={heading} className="mt-3 min-w-0 space-y-3">
      <div>
        <h4 id={heading} className="font-sans text-sm font-semibold text-ink">{evidence.benchmark}</h4>
        {!onOpenPdf && <p className="text-xs text-ink-soft">{scope}{evidence.partial ? ' · Partial results' : ''}</p>}
        {groups.length > 0 && <Badge tone="ok" className="mt-1">Verified</Badge>}
      </div>
      {groups.map((rows, index) => {
        const { metric, split, protocol, unit, direction } = rows[0]
        const label = [metric, split, protocol, unit === 'number' || !unit ? 'Number' : unit,
          direction === 'lower' ? 'Lower is better' : direction === 'higher' ? 'Higher is better' : null].filter(Boolean).join(' · ')
        return (
          <section key={index} aria-label={`${evidence.benchmark} · ${label}`} className="min-w-0 space-y-2">
            <h5 className="font-sans text-xs font-semibold text-ink-soft">{label}</h5>
            <BenchmarkScoreChart rows={rows} source={source} />
            <div className="overflow-x-auto rounded-lg border border-line">
              <table aria-label={label} className="w-full text-left text-xs text-ink">
                <thead className="bg-sunken text-ink-soft"><tr><th scope="col" className="px-3 py-2">Model</th><th scope="col" className="px-3 py-2">Score</th><th scope="col" className="px-3 py-2">Evidence</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {rows.map((row, rowIndex) => <tr key={rowIndex}>
                    <th scope="row" className="px-3 py-2 align-top font-medium">{row.model}<span className="block text-ink-soft">{row.paper_title}</span></th>
                    <td className="tabular whitespace-nowrap px-3 py-2 align-top">{formatScore(row)}</td>
                    <td className="min-w-24 px-3 align-top">
                      {source(row)}
                      {(row.quote || row.protocol_quote) && <details className="pb-2 text-ink-soft">
                        <summary className="cursor-pointer">Quotes</summary>
                        {row.quote && <blockquote className="mt-1">{row.quote}</blockquote>}
                        {row.protocol_quote && row.protocol_quote !== row.quote && <blockquote className="mt-1">{row.protocol_quote}</blockquote>}
                      </details>}
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>
          </section>
        )
      })}
      {(provisional.length > 0 || reviewReasons.length > 0) && <div className="space-y-1 text-sm text-ink-soft">
        <Badge tone="warn">Needs verification</Badge>
        {reviewReasons.length > 0 && <ul className="list-disc pl-5">{reviewReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
        {provisional.length > 0 && <ul className="divide-y divide-line">
          {provisional.map((row, index) => <li key={index} className="flex flex-wrap items-center gap-x-2 py-1">
            <span className="font-medium text-ink">{row.model}</span>
            <span>{[row.metric, formatScore(row), row.protocol].filter(Boolean).join(' · ')}</span>
            {source(row)}
          </li>)}
        </ul>}
      </div>}
      {groups.length === 0 && provisional.length === 0 && <p className="text-sm text-ink-soft">No benchmark scores</p>}
    </section>
  )
}
