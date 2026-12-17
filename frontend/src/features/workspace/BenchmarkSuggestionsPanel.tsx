import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ExternalLink, Loader2, Search } from 'lucide-react'
import { describeError, discoverBenchmarkSuggestions, getBenchmarkSuggestions, type BenchmarkSuggestions } from '@/api/client'
import { useFallbackToast } from '@/components/Toast'

interface SuggestionState {
  data?: BenchmarkSuggestions
  searching?: boolean
  progress?: string
  error?: string
  retryLoad?: boolean
}

const BUTTON = 'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-ink hover:border-brand hover:text-brand focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50'

function isPaperLink(value: string) {
  if (!/^https?:\/\//i.test(value)) return false
  try { return !!new URL(value).hostname } catch { return false }
}

export function BenchmarkSuggestionsPanel({ projectId, paperSearchBusy, onChooseQuery }: {
  projectId: string; paperSearchBusy: boolean; onChooseQuery: (query: string, benchmark: string) => void
}) {
  const headingId = useId()
  const [state, setState] = useState<SuggestionState>({ searching: true })
  const active = useRef(false)
  const pending = useRef(false)
  const notifyFallback = useFallbackToast()

  const request = useCallback(async (searchAgain = false) => {
    if (pending.current) return
    pending.current = true
    const update = (next: SuggestionState) => {
      if (active.current) setState((current) => ({ data: current.data, ...next }))
    }
    update({ searching: true })
    try {
      let fallbackNotified = false
      const data = searchAgain ? await discoverBenchmarkSuggestions(projectId, (text, phase) => {
        if (!active.current) return
        if (phase === 'model_fallback' && !fallbackNotified) {
          notifyFallback()
          fallbackNotified = true
        }
        update({ searching: true, progress: text })
      }) : await getBenchmarkSuggestions(projectId)
      update({ data })
    } catch (error) {
      update({ error: describeError(error), retryLoad: !searchAgain })
    } finally {
      pending.current = false
    }
  }, [notifyFallback, projectId])

  useEffect(() => {
    active.current = true
    void request()
    return () => { active.current = false }
  }, [request])

  const { data, searching, error, retryLoad } = state
  const suggestions = data?.suggestions.filter((item) => isPaperLink(item.originalPaperUrl)) ?? []

  return (
    <section aria-labelledby={headingId} className="mt-2 rounded-lg border border-line bg-canvas p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id={headingId} className="font-sans text-sm font-semibold tracking-normal text-ink">Suggested benchmarks</h3>
        </div>
        <button type="button" onClick={() => void request(true)} disabled={!data || searching}
          className={BUTTON}>{data?.searched ? 'Search again' : 'Find benchmarks'}</button>
      </div>
      {searching && (
        <p role="status" className="mt-2 flex items-center gap-2 text-sm text-ink-soft">
          <Loader2 aria-hidden size={15} className="shrink-0 animate-spin motion-reduce:animate-none" />
          {state.progress ?? 'Looking for benchmarks that match your task…'}
        </p>
      )}
      {data?.searched && !suggestions.length && !searching && !error && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-ink-soft">No matching benchmarks found.</p>
        </div>
      )}
      {error && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-bad">{error}</p>
          {retryLoad && <button type="button" onClick={() => void request()} className={BUTTON}>Try again</button>}
        </div>
      )}
      {suggestions.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {suggestions.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
              <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                <h4 className="font-sans text-sm font-semibold text-ink">{item.name}</h4>
                {item.reason && <p className="mt-1 text-sm text-ink-soft">{item.reason}</p>}
                {item.origin && isPaperLink(item.origin.url)
                  ? <a href={item.origin.url} target="_blank" rel="noreferrer" title={item.origin.title}
                    className="mt-1 inline-block min-h-8 py-1 text-sm font-medium text-brand underline underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-brand">
                    Open source <ExternalLink aria-hidden size={13} className="inline align-text-bottom" />
                  </a>
                  : <p className="text-xs text-ink-faint">Original paper could not be verified.</p>}
              </div>
              <button type="button" aria-label={`Use query for ${item.name}`} disabled={!!searching || paperSearchBusy}
                onClick={() => onChooseQuery(item.paperQuery || item.name, item.name)} className={BUTTON}>
                <Search aria-hidden size={15} />Use query
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
