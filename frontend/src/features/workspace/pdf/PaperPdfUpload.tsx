import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { FileUp } from 'lucide-react'
import { describeError, getPaperPdfFile, listPaperPdfs, uploadPaperPdf, type StoredPaperPdf } from '@/api/client'

export function PaperPdfUpload({ projectId, onUploaded, selectionFull = false }: {
  projectId: string; onUploaded: () => Promise<unknown>; selectionFull?: boolean
}) {
  const [uploads, setUploads] = useState<StoredPaperPdf[]>([])
  const [pendingFile, setPendingFile] = useState('')
  const [savedTitle, setSavedTitle] = useState('')
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    void listPaperPdfs(projectId).then((saved) => {
      if (active) setUploads((items) => [...items, ...saved.filter((item) => !items.some((current) => current.uploadId === item.uploadId))])
    }).catch((failure) => {
      if (active) setError(describeError(failure))
    })
    return () => { active = false }
  }, [projectId])

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || pendingFile || selectionFull) return
    setError('')
    setSavedTitle('')
    setPendingFile(file.name)
    try {
      const saved = await uploadPaperPdf(projectId, file)
      setUploads((items) => [saved, ...items.filter((item) => item.uploadId !== saved.uploadId)])
      setSavedTitle(saved.title)
      void onUploaded().catch((failure) => setError(describeError(failure)))
    } catch (failure) {
      setError(describeError(failure))
    } finally {
      setPendingFile('')
    }
  }

  const download = async (upload: StoredPaperPdf) => {
    try {
      const url = URL.createObjectURL(await getPaperPdfFile(projectId, upload.uploadId))
      const link = document.createElement('a')
      link.href = url
      link.download = `${upload.title}.pdf`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) {
      setError(describeError(failure))
    }
  }

  return <>
    <input ref={fileInput} hidden type="file" name="file" aria-label="PDF file" accept=".pdf,application/pdf"
      onChange={(event) => void upload(event)} />
    <button type="button" disabled={selectionFull} aria-disabled={!!pendingFile || selectionFull}
      onClick={() => { if (!pendingFile && !selectionFull) fileInput.current?.click() }}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-medium text-white hover:underline focus-visible:outline-2 focus-visible:outline-white aria-disabled:opacity-50">
      <FileUp size={15} aria-hidden />Upload PDF
    </button>
    {(pendingFile || savedTitle) && <p role="status" className="basis-full break-words text-xs text-white">
      {pendingFile ? `Saving ${pendingFile}…` : `Saved “${savedTitle}” and added it to comparison.`}
    </p>}
    {error && <p role="alert" className="basis-full rounded-lg bg-bad-bg p-2 text-sm text-bad">{error}</p>}
    {uploads.length > 0 && <details className="basis-full">
      <summary className="cursor-pointer rounded-md text-sm font-medium text-white hover:underline focus-visible:outline-2 focus-visible:outline-white">Saved PDFs · {uploads.length}</summary>
      <ul aria-label="Saved PDFs" className="mt-2 space-y-1">
      {uploads.map((upload) => <li key={upload.uploadId}>
        <button type="button" onClick={() => void download(upload)} className="text-sm text-white underline">
          Download {upload.title}
        </button>
      </li>)}
      </ul>
    </details>}
  </>
}
