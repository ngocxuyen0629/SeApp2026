import type { BenchmarkEvidence } from '@/api/client'
import { Badge } from '@/components/ui'

function SourceLink({ url, label }: { url?: string | null; label: string }) {
  return url && /^https?:\/\//i.test(url)
    ? <a href={url} target="_blank" rel="noreferrer" className="break-words text-brand underline underline-offset-2">{label}</a>
    : <span>{label}</span>
}

export function BenchmarkEvidencePanel({ snapshot }: { snapshot: BenchmarkEvidence }) {
  const verified = snapshot.status === 'found' ? snapshot.results ?? [] : []
  const observations = snapshot.visual_observations ?? []
  const scope = snapshot.ranking_scope === 'leaderboard' ? 'Official leaderboard'
    : snapshot.ranking_scope === 'all_windows' ? 'Across searched periods' : 'Latest period with verified results'
  const groups = new Map<string, typeof verified>()
  for (const item of verified) {
    const label = [item.metric, item.split, item.protocol, item.unit === '%' ? '%' : null].filter(Boolean).join(' · ')
    const group = groups.get(label)
    if (group) group.push(item)
    else groups.set(label, [item])
  }

  return (
    <details className="my-3 rounded-lg border border-line bg-surface px-3">
      <summary className="min-h-10 cursor-pointer py-2.5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-brand">
        <span className="mr-2 font-medium">{snapshot.benchmark} benchmark evidence</span>
        <Badge tone={verified.length ? 'ok' : 'neutral'}>{verified.length ? `${verified.length} verified` : 'No verified score'}</Badge>
        {snapshot.partial && <Badge tone="warn" className="ml-1">Partial search</Badge>}
        {observations.length > 0 && <Badge tone="warn" className="ml-1">{observations.length} provisional</Badge>}
      </summary>
      <div className="space-y-3 border-t border-line py-3 text-sm">
        {snapshot.origin_title && <p className="text-xs text-ink-soft">Benchmark paper <SourceLink url={snapshot.origin_url} label={snapshot.origin_title} /></p>}
        {!!snapshot.windows?.length && <p className="text-xs text-ink-soft">Searched {snapshot.windows.map(({ start, end }) => `${start} – ${end}`).join(', ')}</p>}
        {verified.length > 0 && <section aria-label="Verified benchmark scores" className="space-y-2">
          <p className="text-xs text-ink-soft">{scope}. Each evaluation setup has its own rank.</p>
          {[...groups].map(([label, rows]) => <div key={label} className="rounded-md border border-line p-2.5">
            <h4 className="break-words text-xs font-medium text-ink-soft">{label}</h4>
            <ul className="mt-1 divide-y divide-line">
              {rows.map((item) => <li key={`${item.paper_title}-${item.model}-${item.score}-${item.rank}`} className="py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <p className="min-w-0 break-words font-medium text-ink">{item.rank > 0 && <span className="mr-2 tabular text-ink-soft">#{item.rank}</span>}{item.model}</p>
                  <span className="tabular font-semibold text-ink">{item.score}{item.unit === '%' ? '%' : ''}</span>
                </div>
                <div className="mt-0.5 text-xs text-ink-soft"><SourceLink url={item.source_url} label={item.paper_title} />{item.page ? ` · p. ${item.page}` : ''}</div>
                {item.quote && <p className="mt-1 break-words text-xs text-ink-soft">{item.quote}</p>}
                {!!item.protocol_source_urls?.length && <div className="mt-1 flex flex-wrap gap-x-3 text-xs">
                  {item.protocol_source_urls.map((url, index) => <SourceLink key={url} url={url} label={`Protocol source ${index + 1}`} />)}
                </div>}
              </li>)}
            </ul>
          </div>)}
        </section>}
        {observations.length > 0 && <section aria-label="Provisional observations" className="rounded-md border border-line bg-canvas p-2.5">
          <h4 className="text-xs font-medium text-ink">Provisional observations</h4>
          <p className="mt-0.5 text-xs text-ink-soft">These PDF scores still need verification before ranking.</p>
          <ul className="mt-1 divide-y divide-line">
            {observations.map((item) => <li key={`${item.paper_title}-${item.model}-${item.metric}-${item.protocol}-${item.score}`} className="break-words py-1.5 text-xs text-ink-soft">
              <p><span className="font-medium text-ink">{item.model}</span> · {item.metric} {item.score}{item.unit === '%' ? '%' : ''}{item.protocol ? ` · ${item.protocol}` : ''}</p>
              <SourceLink url={item.source_url} label={item.paper_title} />{item.page ? ` · p. ${item.page}` : ''}
            </li>)}
          </ul>
        </section>}
      </div>
    </details>
  )
}
