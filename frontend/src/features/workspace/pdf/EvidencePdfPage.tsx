import { useEffect, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { ApiError, apiBlob } from '@/api/http'
import { useDocumentTitle } from '@/lib/useDocumentTitle'

export function EvidencePdfPage() {
  const { projectId = '', evidenceId = '' } = useParams()
  const { hash } = useLocation()
  const path = `/projects/${encodeURIComponent(projectId)}/evidence/${encodeURIComponent(evidenceId)}/pdf`
  return <PdfViewer key={path} path={path} page={/^#page=[1-9]\d*$/.test(hash) ? hash : ''} />
}

function PdfViewer({ path, page }: { path: string; page: string }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useDocumentTitle('Analyzed PDF — Scholia')

  useEffect(() => {
    let active = true
    let objectUrl: string | undefined
    apiBlob(path).then((file) => {
      if (!active) return
      if (!file || file.type !== 'application/pdf' || !file.size) throw new Error('Invalid PDF response')
      objectUrl = URL.createObjectURL(file)
      setUrl(objectUrl)
    }).catch((cause: unknown) => {
      if (!active) return
      setError(cause instanceof ApiError && cause.status === 404
        ? 'The analyzed PDF is no longer available.'
        : 'Could not load the analyzed PDF.')
    })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path, attempt])

  return <main className="flex h-dvh flex-col bg-canvas text-ink">
    <header className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4">
      <h1 className="font-sans text-base font-semibold tracking-normal">Analyzed PDF{page && ` · Page ${page.slice(6)}`}</h1>
      {url && <a href={url} download="analyzed-paper.pdf" className="rounded py-2 text-sm font-medium text-brand underline underline-offset-2">Download PDF</a>}
    </header>
    {url ? <iframe src={url + page} title="Analyzed PDF" className="min-h-0 w-full flex-1" /> :
      <div className="p-4 text-sm">
        {error ? <>
          <p role="alert">{error}</p>
          <button type="button" className="min-h-10 rounded font-medium text-brand underline" onClick={() => {
            setError('')
            setAttempt((count) => count + 1)
          }}>Try again</button>
        </> : <p role="status">Loading PDF…</p>}
      </div>}
  </main>
}
