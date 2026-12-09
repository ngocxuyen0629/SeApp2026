import { Navigate, useParams, useSearchParams } from 'react-router-dom'

export function EvidencePage() {
  const { projectId = '' } = useParams()
  const [params] = useSearchParams()
  const next = new URLSearchParams(params)
  next.set('tab', 'matrix')
  return <Navigate to={`/projects/${projectId}?${next}`} replace />
}
