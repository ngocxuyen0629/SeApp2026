import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { FileUp, Loader2 } from 'lucide-react'
import { confirmPaperPdf, getPaperPdfFile, inspectPaperPdf, listPaperPdfEvidence, suggestPaperPdfBenchmarks, type PaperPdfBenchmarkSuggestion, type PaperPdfEvidence } from '@/api/client'
import { BenchmarkEvidencePanel } from './BenchmarkEvidencePanel'

const maxPdfSize = 20 * 1024 * 1024
const field = 'mt-1 block min-h-10 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-brand'
const primary = 'btn-aurora inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-40'
export const pdfButton = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-sm font-medium text-ink hover:border-brand hover:text-brand focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-40'

const readStatus: Record<string, string> = {
  readable: 'PDF processed',
  read: 'PDF processed',
  image_only: 'Image-only PDF',
  encrypted: 'Encrypted PDF',
  unreadable: 'Unreadable PDF',
  timeout: 'PDF analysis timed out',
  page_limit: 'PDF exceeds the page limit',
}

function requestStatus(error: unknown) {
  return typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
}

function pdfError(error: unknown, fallback: string) {
  switch (requestStatus(error)) {
    case 0: return 'Could not connect to the server. Check your connection and try again.'
    case 401: return 'Your session has expired. Sign in again.'
    case 403: return 'You do not have access to this PDF.'
    case 404: return 'This PDF is no longer available.'
    case 413: return 'The PDF exceeds the size or page limit.'
    case 422: return 'Could not read this PDF. It may be damaged or encrypted.'
    default: return fallback
  }
}

const benchmarkAliases = new Set(['gsm8k', 'math', 'cityscapes', 'cifar10', 'cifar100', 'imagenet1k'])

function benchmarkKey(value: string) {
  const name = value.trim().toLowerCase().replace(/\s+/g, ' ')
  const compact = name.replace(/[- ]/g, '')
  return benchmarkAliases.has(compact) ? compact : name
}

type PdfSource = { upload: PaperPdfEvidence; page?: number }

function PdfViewer({ projectId, source, close }: { projectId: string; source: PdfSource; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const element = ref.current
    element?.showModal?.()
    return () => { if (element?.open) element.close?.() }
  }, [])
  useEffect(() => {
    let current = true
    let objectUrl = ''
    getPaperPdfFile(projectId, source.upload.uploadId).then((file) => {
      if (!current) return
      objectUrl = URL.createObjectURL(file)
      setUrl(`${objectUrl}${source.page ? `#page=${source.page}` : ''}`)
    }).catch((err) => { if (current) setError(pdfError(err, 'Could not open the PDF. Try again.')) })
    return () => {
      current = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [projectId, source])
  return (
    <dialog ref={ref} aria-labelledby={heading} onCancel={(event) => { event.preventDefault(); close() }}
      className="fixed inset-0 m-auto max-h-[92dvh] w-[min(94vw,76rem)] max-w-none overflow-hidden rounded-xl border border-line bg-surface text-ink shadow-pop backdrop:bg-black/60">
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <h2 id={heading} className="min-w-0 flex-1 font-sans text-base font-semibold">{source.upload.title}{source.page ? ` · Page ${source.page}` : ''}</h2>
        {url && <a className={pdfButton} href={url} target="_blank" rel="noreferrer">Open in new tab</a>}
        <button type="button" className={pdfButton} onClick={close}>Close PDF</button>
      </header>
      {error ? <p role="alert" className="p-4 text-sm text-bad">{error}</p>
        : url ? <iframe title="PDF contents" src={url} className="block h-[min(75dvh,64rem)] w-full bg-canvas" />
          : <p role="status" className="p-4 text-sm text-ink-soft">Loading PDF…</p>}
    </dialog>
  )
}

export function PaperPdfUpload({ projectId, paperCount, benchmark, formId, open, onOpenChange, refreshPapers }: {
  projectId: string
  paperCount: number
  benchmark?: string
  formId: string
  open: boolean
  onOpenChange: (value: boolean) => void
  refreshPapers: () => Promise<void>
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const [uploads, setUploads] = useState<PaperPdfEvidence[]>([])
  const [listError, setListError] = useState('')
  const [file, setFile] = useState<File>()
  const [enteredBenchmark, setEnteredBenchmark] = useState<{ value: string; fromSuggestion?: boolean }>()
  const [suggestions, setSuggestions] = useState<{ file: File; items: PaperPdfBenchmarkSuggestion[] | null; failed?: boolean }>()
  const [title, setTitle] = useState('')
  const [pending, setPending] = useState<PaperPdfEvidence>()
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState<'reading' | 'saving' | 'checking' | null>(null)
  const [source, setSource] = useState<PdfSource>()
  const [recheck, setRecheck] = useState(false)
  const listRequest = useRef(0)
  const previousPaperCount = useRef(paperCount)
  const busyRef = useRef(false)
  const requestedBenchmark = enteredBenchmark?.value ?? benchmark ?? ''
  const benchmarkName = requestedBenchmark.trim()
  const validBenchmark = benchmarkName.length >= 2 && benchmarkName.length <= 100
  const currentSuggestions = suggestions?.file === file ? suggestions : undefined
  const loadUploads = async () => {
    const request = ++listRequest.current
    try {
      const items = await listPaperPdfEvidence(projectId)
      if (request === listRequest.current) {
        setUploads(items)
        setListError('')
      }
      return items
    } catch (err) {
      if (request === listRequest.current) setListError(pdfError(err, 'Could not load uploaded PDFs.'))
      return undefined
    }
  }

  useEffect(() => {
    void loadUploads()
    return () => { listRequest.current++ }
  }, [projectId])
  useEffect(() => {
    if (paperCount < previousPaperCount.current) void loadUploads()
    previousPaperCount.current = paperCount
  }, [paperCount])
  useEffect(() => {
    if (open) fileInput.current?.focus()
    else {
      setFile(undefined)
      setSuggestions(undefined)
      setEnteredBenchmark((current) => current?.fromSuggestion ? undefined : current)
    }
  }, [open])
  useEffect(() => { titleInput.current?.focus() }, [pending])
  useEffect(() => {
    if (!open || pending || !file) return
    let active = true
    suggestPaperPdfBenchmarks(projectId, file).then((items) => {
      if (active) setSuggestions({ file, items })
    }).catch(() => {
      if (active) setSuggestions({ file, items: null, failed: true })
    })
    return () => { active = false }
  }, [projectId, open, pending, file])

  function review(upload: PaperPdfEvidence) {
    setPending(upload)
    setTitle(upload.title)
    setIssue('')
    setRecheck(false)
    onOpenChange(true)
  }

  function closeForm() {
    onOpenChange(false)
    setPending(undefined)
    setFile(undefined)
    setEnteredBenchmark(undefined)
    setIssue('')
    setRecheck(false)
  }

  async function saved(upload: PaperPdfEvidence) {
    setUploads((items) => [upload, ...items.filter((item) => item.uploadId !== upload.uploadId)])
    setNotice('Paper and benchmark results saved.')
    closeForm()
    await Promise.all([refreshPapers(), loadUploads()])
  }

  async function recover(err: unknown, upload?: PaperPdfEvidence) {
    if (![0, 408, 504].some((status) => status === requestStatus(err))) {
      setIssue(pdfError(err, upload ? 'Could not save the paper. Check the title and try again.' : 'Could not verify the benchmark. Check the PDF and selected benchmark, then try again.'))
      return
    }
    setRecheck(true)
    const items = await loadUploads()
    const completed = items?.find((item) => item.uploadId === upload?.uploadId && item.paperId)
    if (completed) {
      await saved(completed)
      return
    }
    if (items?.some((item) => !item.paperId)) {
      setIssue('The request was interrupted. Check the pending uploads below before trying again.')
    } else {
      setIssue('The server may still be processing the PDF. Check for saved results before trying again.')
    }
  }

  async function confirm(upload: PaperPdfEvidence, confirmedTitle?: string) {
    setBusy('saving')
    try {
      await saved(await confirmPaperPdf(projectId, upload.uploadId, confirmedTitle))
    } catch (err) { await recover(err, upload) }
  }

  async function inspect(event: FormEvent) {
    event.preventDefault()
    if (!file || !validBenchmark || busyRef.current || recheck) return
    busyRef.current = true
    setBusy('reading')
    setIssue('')
    setNotice('')
    try {
      const inspected = await inspectPaperPdf(projectId, file, benchmarkName)
      if (inspected.paperId) {
        await saved(inspected)
      } else {
        setUploads((items) => [inspected, ...items.filter((item) => item.uploadId !== inspected.uploadId)])
        review(inspected)
        if (inspected.matchedPaperId) await confirm(inspected)
      }
    } catch (err) { await recover(err) } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  async function saveTitle(event: FormEvent) {
    event.preventDefault()
    if (!pending || busyRef.current || recheck || (!pending.matchedPaperId && !title.trim())) return
    busyRef.current = true
    setIssue('')
    try {
      await confirm(pending, pending.matchedPaperId ? undefined : title.trim())
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  async function checkAgain() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy('checking')
    try {
      const items = await loadUploads()
      const completed = items?.find((item) => item.uploadId === pending?.uploadId && item.paperId)
      if (completed) await saved(completed)
      else if (items) {
        setRecheck(false)
        setIssue('Saved results checked. Resume a pending upload or try again.')
      }
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  const waiting = uploads.filter((item) => !item.paperId && item.uploadId !== pending?.uploadId)
  const matches = (item: PaperPdfEvidence) => !benchmark || benchmarkKey(item.evidence.benchmark) === benchmarkKey(benchmark)
  const current = uploads.filter((item) => item.paperId && matches(item))
  const other = uploads.filter((item) => item.paperId && !matches(item))
  const uploadCard = (upload: PaperPdfEvidence) => (
    <article key={upload.uploadId} className="rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-44">
          <h3 className="break-words font-sans text-sm font-semibold text-ink">{upload.title}</h3>
          {readStatus[upload.readStatus] && <p className="text-xs text-ink-soft">{readStatus[upload.readStatus]}</p>}
        </div>
        <button type="button" className={pdfButton} onClick={() => setSource({ upload })}>Open PDF</button>
      </div>
      <BenchmarkEvidencePanel evidence={upload.evidence} reviewReasons={upload.reviewReasons} onOpenPdf={(page) => setSource({ upload, page })} />
    </article>
  )

  return (
    <>
      {open && <div id={formId} className="mb-3 space-y-3 rounded-xl border border-line bg-surface p-4">
        {pending ? <>
          <form className="space-y-3" onSubmit={saveTitle} aria-busy={busy !== null}>
            {pending.matchedPaperId ? <p className="text-sm text-ink">This PDF matches {pending.title}.</p>
              : <label className="block text-xs font-medium text-ink-soft">Paper title
                <input ref={titleInput} className={field} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={1000} required disabled={busy !== null} />
              </label>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy !== null || recheck || (!title.trim() && !pending.matchedPaperId)} className={primary}>
                {busy === 'saving' && <Loader2 aria-hidden size={15} className="animate-spin" />}
                {pending.matchedPaperId ? 'Link PDF' : 'Save paper'}
              </button>
              <button type="button" className={pdfButton} onClick={closeForm} disabled={busy !== null}>Close</button>
            </div>
          </form>
          {uploadCard(pending)}
        </> : <form className="space-y-3" onSubmit={inspect} aria-busy={busy !== null}>
          <p className="text-xs text-ink-soft">Upload is for ML papers with benchmark results. For other papers, use “Add a paper by hand”.</p>
          <label className="block text-xs font-medium text-ink-soft">PDF file
            <input ref={fileInput} className={field} type="file" accept="application/pdf,.pdf" required disabled={busy !== null}
              onChange={(event) => {
                const selected = event.target.files?.[0]
                const invalid = selected && (!selected.size || selected.size > maxPdfSize ||
                  (selected.type !== 'application/pdf' && !/\.pdf$/i.test(selected.name)))
                if (invalid) event.target.value = ''
                setSuggestions(undefined)
                setEnteredBenchmark((current) => current?.fromSuggestion ? undefined : current)
                setFile(invalid ? undefined : selected)
                setIssue(invalid ? 'Choose a PDF up to 20 MiB.' : '')
              }} />
          </label>
          <label className="block text-xs font-medium text-ink-soft">Benchmark
            <input className={field} value={requestedBenchmark} onChange={(event) => setEnteredBenchmark({ value: event.target.value })}
              disabled={busy !== null} minLength={2} maxLength={100} required />
          </label>
          {file && !currentSuggestions && <p role="status" className="text-xs text-ink-soft">Finding benchmarks in the PDF…</p>}
          {currentSuggestions?.failed && <p role="status" className="text-xs text-ink-soft">Could not load suggestions. Enter a benchmark manually.</p>}
          {currentSuggestions?.items?.length === 0 && <p role="status" className="text-xs text-ink-soft">No benchmarks found in the result tables. Enter a benchmark manually.</p>}
          {!!currentSuggestions?.items?.length && <section aria-label="Suggested benchmarks" className="space-y-1.5">
            <p className="text-xs font-medium text-ink-soft">Suggested benchmarks</p>
            <ul className="flex flex-wrap gap-2">
              {currentSuggestions.items.map(({ benchmark, page }) => (
                <li key={`${benchmark}-${page}`}>
                  <button type="button" className={pdfButton} aria-pressed={requestedBenchmark === benchmark} disabled={busy !== null}
                    onClick={() => setEnteredBenchmark({ value: benchmark, fromSuggestion: true })}>
                    {benchmark} · Page {page}
                  </button>
                </li>
              ))}
            </ul>
          </section>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={!file || !validBenchmark || busy !== null || recheck} className={primary}>
              {busy === 'reading' ? <Loader2 aria-hidden size={15} className="animate-spin" /> : <FileUp aria-hidden size={15} />}
              {busy === 'reading' ? 'Verifying benchmark…' : 'Verify benchmark'}
            </button>
            <button type="button" className={pdfButton} onClick={closeForm} disabled={busy !== null}>Close</button>
          </div>
        </form>}
        {issue && <p role="alert" className="text-sm text-bad">{issue}</p>}
        {recheck && <button type="button" className={pdfButton} disabled={busy !== null} onClick={() => void checkAgain()}>
          {busy === 'checking' ? 'Checking…' : 'Check for saved results'}
        </button>}
      </div>}
      {notice && <p role="status" className="mb-3 text-sm text-ok">{notice}</p>}
      {(listError || uploads.length > 0) && <section aria-label="Uploaded PDFs" className="space-y-2">
        {listError && <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-bad">{listError}</p>
          <button type="button" className={pdfButton} onClick={() => void loadUploads()}>Reload uploads</button>
        </div>}
        {waiting.length > 0 && <ul className="space-y-1">
          {waiting.map((item) =>
            <li key={item.uploadId} className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
              <button type="button" className={pdfButton} disabled={busy !== null} onClick={() => review(item)}>Resume {item.title}</button>
              <span>{item.evidence.benchmark} · Waiting for you to confirm the title</span>
            </li>)}
        </ul>}
        {current.length + other.length > 0 && <details className="space-y-2">
          <summary className="cursor-pointer text-sm font-medium text-brand">Saved PDFs · {current.length + other.length}</summary>
          {current.map(uploadCard)}
          {other.length > 0 && <details className="space-y-2">
            <summary className="cursor-pointer text-sm font-medium text-brand">PDFs for other benchmarks</summary>
            {other.map(uploadCard)}
          </details>}
        </details>}
      </section>}
      {source && <PdfViewer projectId={projectId} source={source} close={() => setSource(undefined)} />}
    </>
  )
}
