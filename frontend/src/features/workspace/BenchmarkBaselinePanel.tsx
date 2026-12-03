import { ExternalLink } from 'lucide-react'
import type { BenchmarkBaseline } from '@/api/client'
import { formatScore } from './BenchmarkScoreChart'
import { H3 } from './shared'

function sourceHref(value?: string | null, page?: number | null) {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!url.hash && page && Number.isSafeInteger(page) && page > 0) url.hash = `page=${page}`
    return url.href
  } catch {
    return null
  }
}

const SOURCE_LINK = 'inline-flex min-h-11 items-center gap-1 break-words text-brand underline underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-brand'

export function BenchmarkBaselinePanel({ snapshots, benchmark, running = false }: {
  snapshots: BenchmarkBaseline[]; benchmark?: string; running?: boolean
}) {
  const empty = <p role={running ? 'status' : undefined} className="mt-3 text-sm text-ink-soft">
    {running ? 'Checking papers for source-backed scores…'
      : `No source-backed baseline measurements were saved for ${benchmark || 'this search'}.`}
  </p>
  return (
    <section aria-label="Baseline comparison" className="my-3 min-w-0 rounded-xl border border-line bg-surface p-4">
      <h3 className={`${H3} text-ink`}>Baseline comparison</h3>
      {benchmark && <p className="mt-1 break-words text-sm text-ink-soft">{benchmark}</p>}
      {running && snapshots.some(({ results }) => results.length > 0) &&
        <p role="status" className="mt-2 text-sm text-ink-soft">Checking for more scores…</p>}
      {snapshots.length === 0 ? empty : snapshots.map(({ task, results }, index) => (
        <section key={`${task}:${index}`} aria-label={task || undefined} className="mt-3">
          {task && <h4 className="break-words font-sans text-sm font-medium text-ink">{task}</h4>}
          {results.length === 0 ? empty : <BaselineTables results={results} />}
        </section>
      ))}
    </section>
  )
}

function BaselineTables({ results }: { results: BenchmarkBaseline['results'] }) {
  const groups = new Map<string, { label: string; rows: BenchmarkBaseline['results'] }>()
  for (const [index, row] of results.entries()) {
    const fields = [row.metric, row.split, row.unit, row.protocol]
    // Unknown split or protocol cannot establish that two measurements are comparable.
    const key = fields.every(Boolean) ? JSON.stringify(fields) : `row:${index}`
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { label: [row.metric, row.split || 'Split not reported', row.unit,
      row.protocol || 'Protocol not reported'].filter(Boolean).join(' · '), rows: [row] })
  }

  return (
    <div className="mt-2 space-y-3">
      {[...groups].map(([key, { label, rows }]) => (
        <div key={key} className="min-w-0 rounded-lg border border-line">
          <table className="w-full table-fixed text-left text-sm">
            <caption className="break-words border-b border-line bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-soft">
              {label}
            </caption>
            <thead className="border-b border-line text-xs text-ink-soft">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Model and paper</th>
                <th scope="col" className="w-1/4 px-3 py-2 text-right font-medium">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((item, index) => {
                const link = sourceHref(item.source_url, item.page)
                const location = [item.table, item.page ? `p. ${item.page}` : null].filter(Boolean).join(' · ')
                const protocolLinks = [...new Set(item.protocol_source_urls?.map((url) => sourceHref(url))
                  .filter((url): url is string => url !== null))]
                return (
                  <tr key={`${item.paper_title}-${item.model}-${item.score}-${index}`}>
                    <th scope="row" className="px-3 py-2 align-top font-normal [overflow-wrap:anywhere]">
                      <p className="font-medium text-ink">{item.model}</p>
                      <p className="mt-0.5 text-xs text-ink-soft">{item.paper_title}</p>
                      {link ? <a href={link} target="_blank" rel="noreferrer"
                        aria-label={`Open result source for ${item.model}${location ? ` · ${location}` : ''}`}
                        className={`text-xs ${SOURCE_LINK}`}>
                        {location || 'Result source'} <ExternalLink aria-hidden size={12} className="shrink-0" />
                      </a> : location && <p className="mt-1 text-xs text-ink-soft">{location}</p>}
                      {(item.quote || protocolLinks.length > 0) && (
                        <details className="text-xs">
                          <summary className="min-h-11 cursor-pointer py-3.5 font-medium text-brand focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-brand">
                            Evidence for {item.model}
                          </summary>
                          {item.quote && <blockquote className="border-l-2 border-line-strong pl-2 text-ink-soft">{item.quote}</blockquote>}
                          {protocolLinks.length > 0 && <div className="flex flex-wrap gap-x-3">
                            {protocolLinks.map((url, index) => <a key={url} href={url} target="_blank"
                              rel="noreferrer" className={SOURCE_LINK}>Protocol source {index + 1}</a>)}
                          </div>}
                        </details>
                      )}
                    </th>
                    <td className="tabular px-3 py-2 text-right align-top font-semibold text-ink [overflow-wrap:anywhere]">
                      {formatScore(item)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  )
}
