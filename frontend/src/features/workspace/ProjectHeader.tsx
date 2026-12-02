import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate, useOutletContext } from 'react-router-dom'
import { Check, Ellipsis, FileText, Pencil, ShieldCheck, Trash2, X } from 'lucide-react'
import { deleteProject, describeError, renameProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { useProject } from '@/store/project'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { OutlineModal } from './OutlineModal'

/**
 * Keep project actions in the breadcrumb while retaining the project provider's data and refresh behavior.
 */
export function ProjectHeader() {
  const { bundle, refresh } = useProject()
  const outlet = useOutletContext<WorkspaceContext | null>()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [outline, setOutline] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const menu = useRef<HTMLDetailsElement>(null)
  const busyRef = useRef(false)
  busyRef.current = busy
  // Stable, so the dialog keeps its focus while it re-renders; a delete in flight cannot be dismissed.
  const closeOutline = useCallback(() => setOutline(false), [])
  const cancelDelete = useCallback(() => {
    if (busyRef.current) return
    setConfirmingDelete(false)
    setDeleteError(null)
    // The Delete item sits in the closed menu (the dialog skips restoring focus there), so return focus to the menu button.
    menu.current?.querySelector('summary')?.focus()
  }, [])
  useEffect(() => {
    setTarget(document.getElementById('project-actions'))
    const outside = (e: PointerEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [])
  if (!bundle) return null
  const { id, title } = bundle.project

  const save = async () => {
    if (busy) return
    const next = draft.trim()
    if (!next || next === title) { setEditing(false); return }
    setBusy(true)
    setError(null)
    try {
      await renameProject(id, next)
      await refresh()
      outlet?.refresh()
      setEditing(false)
      setError(null)
      if (menu.current) { menu.current.open = false; menu.current.querySelector('summary')?.focus() }
    } catch (e) { setError(describeError(e)) } finally { setBusy(false) }
  }
  /** Deletes only after the user confirms in the dialog; a failure keeps the dialog open with the reason. */
  const remove = async () => {
    if (busy) return
    setBusy(true)
    setDeleteError(null)
    try {
      await deleteProject(id)
      setConfirmingDelete(false)
      outlet?.refresh()
      navigate('/projects')
    } catch (e) { setDeleteError(describeError(e)) } finally { setBusy(false) }
  }
  const askToDelete = () => {
    if (busy) return
    setDeleteError(null)
    setConfirmingDelete(true)
    if (menu.current) menu.current.open = false
  }

  return (
    <>
      <h1 className="sr-only">{title}</h1>
      {target && createPortal(
      <div className="flex items-center gap-1.5">
      <details ref={menu} className="relative" onToggle={(e) => { if (!e.currentTarget.open) { setEditing(false); setError(null) } }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.open = false; e.currentTarget.querySelector('summary')?.focus() } }}>
        <summary aria-label="Project actions" title="Project actions" className="flex size-9 cursor-pointer list-none items-center justify-center rounded-full text-ink hover:bg-sunken hover:text-brand [&::-webkit-details-marker]:hidden">
          <Ellipsis aria-hidden size={19} />
        </summary>
        <div className="absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-xl border border-line bg-surface p-2 text-ink shadow-pop">
        {editing ? (
          <form onSubmit={(e) => { e.preventDefault(); void save() }} className="space-y-2 p-1">
            <label htmlFor="project-title" className="block text-xs text-ink">Project title</label>
            <input id="project-title" value={draft} maxLength={255} autoFocus disabled={busy} onChange={(e) => setDraft(e.target.value)}
              className="h-9 w-full min-w-0 rounded-lg border border-line-strong bg-sunken px-2 text-sm text-ink outline-none focus:border-brand" />
            <div className="flex justify-end gap-1">
              <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(null); menu.current?.querySelector('summary')?.focus() }} aria-label="Cancel" className="inline-flex size-9 items-center justify-center rounded-full text-ink-soft hover:bg-sunken disabled:opacity-50"><X aria-hidden size={16} /></button>
              <button type="submit" disabled={busy || !draft.trim()} aria-label="Save title" className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-xs font-medium text-brand hover:bg-sunken disabled:opacity-50"><Check aria-hidden size={16} />{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        ) : <>
          <button type="button" onClick={() => { setOutline(true); if (menu.current) menu.current.open = false }}
            className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium text-brand hover:bg-brand-soft">
            <FileText aria-hidden size={14} /> Write an outline
          </button>
          <Link to={`/projects/${id}?tab=evidence`} onClick={() => { if (menu.current) menu.current.open = false }}
            className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-ink no-underline hover:bg-sunken">
            <ShieldCheck aria-hidden size={14} /> Evidence
          </Link>
          <button type="button" onClick={() => { setDraft(title); setEditing(true) }} aria-label="Rename project"
            disabled={busy} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-ink hover:bg-sunken disabled:opacity-50">
            <Pencil aria-hidden size={14} /> Rename
          </button>
          <button type="button" onClick={askToDelete} aria-label="Delete project"
            disabled={busy} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-bad hover:bg-bad-bg disabled:opacity-50">
            <Trash2 aria-hidden size={14} /> Delete
          </button>
        </>}
        {error && <p role="alert" className="px-2 pb-1 pt-2 text-xs text-bad">{error}</p>}
        </div>
      </details></div>, target)}
      {outline && <OutlineModal bundle={bundle} onClose={closeOutline} />}
      {confirmingDelete && <ConfirmDialog title={`Delete “${title}”?`} confirmLabel={busy ? 'Deleting…' : 'Delete project'} tone="danger" busy={busy}
        onConfirm={() => void remove()} onCancel={cancelDelete}>
        <p>Its papers, gaps and history will be removed too. This cannot be undone.</p>
        {deleteError && <p role="alert" className="mt-2 text-bad">{deleteError}</p>}
      </ConfirmDialog>}
    </>
  )
}
