import { useId, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { describeError, linkSearchPaper, patchPaper, searchOpenAlexPapers } from '@/api/client'
import type { Paper } from '@/types'

const titleKey = (title: string) => title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '')

export function AddPaperByTitle({ projectId, papers, disabled, refresh }: {
  projectId: string; papers: Paper[]; disabled: boolean; refresh: () => Promise<void>
}) {
  const formId = useId()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    const key = titleKey(title)
    if (busy || disabled || !key) return
    setBusy(true)
    setError('')
    setSaved('')
    try {
      const local = papers.filter((paper) => titleKey(paper.title) === key)
      let matches: Pick<Paper, 'id' | 'title'>[] = local
      if (!local.length) {
        const { results } = await searchOpenAlexPapers(projectId, title.trim())
        matches = results.map(({ paper }) => paper).filter((paper) => titleKey(paper.title) === key)
      }
      if (matches.length !== 1) {
        setError(matches.length ? 'Multiple papers match this title. Choose the right one from the paper list or Search.'
          : 'No exact title match. Check the full title or upload the PDF.')
        return
      }
      const [paper] = matches
      if (!local.length) await linkSearchPaper(projectId, paper.id)
      if (local[0]?.selection !== 'selected') await patchPaper(projectId, paper.id, { selection: 'selected' })
      setSaved(paper.title)
      setTitle('')
      await refresh()
    } catch (failure) {
      setError(describeError(failure))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <button type="button" aria-expanded={open} aria-controls={formId} disabled={disabled || busy}
      onClick={() => setOpen(!open)}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-medium text-white hover:underline focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50">
      <Plus size={15} aria-hidden />Add by hand
    </button>
    <div id={formId} hidden={!open} className="basis-full">
      {open && <form onSubmit={(event) => void submit(event)} className="flex items-end gap-2">
        <label className="min-w-0 flex-1 text-sm font-medium">
          Paper title
          <input autoFocus value={title} readOnly={busy} maxLength={2000}
            aria-invalid={!!error} aria-describedby={error ? `${formId}-error` : undefined}
            onChange={(event) => { setTitle(event.target.value); setError(''); setSaved('') }}
            className="mt-1 block h-11 w-full rounded-lg bg-surface px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-white" />
        </label>
        <button type="submit" disabled={disabled || busy || !titleKey(title)}
          className="h-11 shrink-0 rounded-lg bg-surface px-3 text-sm font-semibold text-brand focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50">
          Add paper
        </button>
      </form>}
      {error && <p id={`${formId}-error`} role="alert" className="mt-2 rounded-lg bg-bad-bg p-2 text-sm text-bad">{error}</p>}
      {(busy || saved) && <p role="status" className="mt-2 break-words text-xs">
        {busy ? 'Looking up paper…' : `“${saved}” is in comparison.`}
      </p>}
    </div>
  </>
}
