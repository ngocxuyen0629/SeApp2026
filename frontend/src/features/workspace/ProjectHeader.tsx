import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText } from 'lucide-react'
import { useProject } from '@/store/project'
import { citablePapers } from '@/lib/outline'
import { OutlineModal } from './OutlineModal'

/**
 * The open project's heading (for screen readers; the sidebar shows which project is open) and its one toolbar
 * action, "Write an outline", offered once there is a paper to cite. Rename, pin and delete live in the sidebar's
 * ⋮ menu for each project, so they are not repeated here.
 */
export function ProjectHeader() {
  const { bundle } = useProject()
  const [outline, setOutline] = useState(false)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  // Stable, so the dialog keeps its focus while it re-renders.
  const closeOutline = useCallback(() => setOutline(false), [])
  useEffect(() => { setTarget(document.getElementById('project-actions')) }, [])
  if (!bundle) return null
  // Without a paper to cite, an outline would be empty headings.
  const canOutline = citablePapers(bundle).length > 0

  return (
    <>
      <h1 className="sr-only">{bundle.project.title}</h1>
      {target && canOutline && createPortal(
        <button type="button" onClick={() => setOutline(true)}
          className="inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-full border border-brand/30 px-3.5 text-xs font-semibold text-brand transition-colors hover:bg-brand-soft">
          <FileText aria-hidden size={14} /> Write an outline
        </button>, target)}
      {outline && <OutlineModal bundle={bundle} onClose={closeOutline} />}
    </>
  )
}
