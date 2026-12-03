import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, ExternalLink, Loader2, Plus } from 'lucide-react'
import { addBenchmarkSuggestion, describeError, discoverBenchmarkSuggestions, getBenchmarkSuggestions, type BenchmarkSuggestions } from '@/api/client'

interface SuggestionState {
  data?: BenchmarkSuggestions
  searching?: boolean
  adding?: string
  error?: string
  retryLoad?: boolean
}

const BUTTON = 'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-ink hover:border-brand hover:text-brand focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50'

function isPaperLink(value: string) {
  if (!/^https?:\/\//i.test(value)) return false
  try { return !!new URL(value).hostname } catch { return false }
}

export function BenchmarkSuggestionsPanel({ projectId }: { projectId: string }) {
  const headingId = useId()
  const [state, setState] = useState<SuggestionState>({ searching: true })
  const active = useRef(false)
  const pending = useRef(false)

  const request = useCallback(async (suggestionId?: string, searchAgain = false) => {
    if (pending.current) return
    pending.current = true
    const update = (next: SuggestionState) => {
      if (active.current) setState((current) => ({ data: current.data, ...next }))
    }
    update(suggestionId ? { adding: suggestionId } : { searching: true })
    try {
      if (suggestionId) {
        update({ data: await addBenchmarkSuggestion(projectId, suggestionId) })
      } else {
        const saved = await getBenchmarkSuggestions(projectId)
        if (!active.current) return
        const search = searchAgain || !saved.searched
        update({ data: saved, searching: search })
        if (search) update({ data: await discoverBenchmarkSuggestions(projectId) })
      }
    } catch (error) {
      // A timed-out add may have been committed. Read the server state before offering the action again.
      if (suggestionId && active.current) {
        const saved = await getBenchmarkSuggestions(projectId).catch(() => undefined)
        if (saved?.suggestions.some((suggestion) => suggestion.id === suggestionId && suggestion.added)) {
          update({ data: saved })
          return
        }
      }
      update({ error: describeError(error), retryLoad: !suggestionId })
    } finally {
      pending.current = false
    }
  }, [projectId])

  useEffect(() => {
    active.current = true
    void request()
    return () => { active.current = false }
  }, [request])

  const { data, searching, adding, error, retryLoad } = state
  const suggestions = data?.suggestions.filter((item) => isPaperLink(item.originalPaperUrl)) ?? []

  return (
    <section aria-labelledby={headingId} className="mb-3 rounded-xl border border-line bg-surface p-4">
      <h2 id={headingId} className="font-sans text-lg font-semibold tracking-normal text-ink">Benchmark gợi ý</h2>
      {searching && (
        <p role="status" className="mt-2 flex items-center gap-2 text-sm text-ink-soft">
          <Loader2 aria-hidden size={15} className="shrink-0 animate-spin motion-reduce:animate-none" />
          Đang tìm benchmark và kiểm chứng bài báo gốc…
        </p>
      )}
      {data?.searched && !suggestions.length && !searching && !error && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-ink-soft">Chưa tìm thấy benchmark phù hợp có bài báo gốc đã được kiểm chứng.</p>
          <button type="button" onClick={() => void request(undefined, true)} className={BUTTON}>Tìm lại gợi ý</button>
        </div>
      )}
      {error && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-bad">{error}</p>
          {retryLoad && <button type="button" onClick={() => void request(undefined, true)} className={BUTTON}>Thử lại</button>}
        </div>
      )}
      {suggestions.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {suggestions.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
              <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                <h3 className="font-sans text-sm font-semibold text-ink">{item.name}</h3>
                {item.reason && <p className="mt-1 text-sm text-ink-soft">{item.reason}</p>}
                {item.dataVerified === false || item.metricVerified === false ? (
                  <p className="mt-1 text-xs text-ink-soft">
                    {item.dataVerified === false && item.metricVerified === false
                      ? 'Chưa đối chiếu dữ liệu và cách chấm.'
                      : item.dataVerified === false ? 'Chưa đối chiếu dữ liệu.' : 'Chưa đối chiếu cách chấm.'}
                  </p>
                ) : null}
                <a href={item.originalPaperUrl} target="_blank" rel="noreferrer"
                  aria-label={`Bài báo gốc của ${item.name}`}
                  className="mt-1 inline-flex min-h-8 items-center gap-1 text-sm font-medium text-brand underline underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-brand">
                  Bài báo gốc <ExternalLink aria-hidden size={13} />
                </a>
              </div>
              {item.added
                ? <span role="status" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-ok"><CheckCircle2 aria-hidden size={15} />Đã thêm benchmark</span>
                : <button type="button" aria-label={`Thêm benchmark ${item.name}`} disabled={!!adding || !!searching}
                  onClick={() => void request(item.id)} className={BUTTON}>
                  {adding === item.id
                    ? <Loader2 aria-hidden size={15} className="animate-spin motion-reduce:animate-none" />
                    : <Plus aria-hidden size={15} />}
                  {adding === item.id ? 'Đang thêm…' : 'Thêm benchmark'}
                </button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
