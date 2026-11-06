import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { Check, Ellipsis, Pencil, Trash2, X } from 'lucide-react'
import { deleteProject, describeError, renameProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { useProject } from '@/store/project'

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
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const menu = useRef<HTMLDetailsElement>(null)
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
  const remove = async () => {
    if (busy) return
    if (!window.confirm(`Delete “${title}”? Its papers, gaps and history will be removed too.`)) return
    setBusy(true)
    setError(null)
    try {
      await deleteProject(id)
      outlet?.refresh()
      navigate('/projects')
    } catch (e) { setError(describeError(e)) } finally { setBusy(false) }
  }

  return (
    <>
      <h1 className="sr-only">{title}</h1>
      {target && createPortal(
      <details ref={menu} className="relative" onToggle={(e) => { if (!e.currentTarget.open) { setEditing(false); setError(null) } }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.open = false; e.currentTarget.querySelector('summary')?.focus() } }}>
        <summary aria-label="Project actions" title="Project actions" className="flex size-9 cursor-pointer list-none items-center justify-center rounded-full text-white/75 hover:bg-white/10 hover:text-peach [&::-webkit-details-marker]:hidden">
          <Ellipsis aria-hidden size={19} />
        </summary>
        <div className="absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-xl border border-white/15 bg-night p-2 text-white shadow-xl">
        {editing ? (
          <form onSubmit={(e) => { e.preventDefault(); void save() }} className="space-y-2 p-1">
            <label htmlFor="project-title" className="block text-xs text-white/75">Project title</label>
            <input id="project-title" value={draft} maxLength={255} autoFocus disabled={busy} onChange={(e) => setDraft(e.target.value)}
              className="h-9 w-full min-w-0 rounded-lg border border-white/25 bg-white/8 px-2 text-sm text-white outline-none focus:border-peach" />
            <div className="flex justify-end gap-1">
              <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(null); menu.current?.querySelector('summary')?.focus() }} aria-label="Cancel" className="inline-flex size-9 items-center justify-center rounded-full text-white/70 hover:bg-white/10 disabled:opacity-50"><X aria-hidden size={16} /></button>
              <button type="submit" disabled={busy || !draft.trim()} aria-label="Save title" className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-xs font-medium text-peach hover:bg-white/10 disabled:opacity-50"><Check aria-hidden size={16} />{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        ) : <>
          <button type="button" onClick={() => { setDraft(title); setEditing(true) }} aria-label="Rename project"
            disabled={busy} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-white/85 hover:bg-white/10 disabled:opacity-50">
            <Pencil aria-hidden size={14} /> Rename
          </button>
          <button type="button" onClick={remove} aria-label="Delete project"
            disabled={busy} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-red-300 hover:bg-red-400/10 disabled:opacity-50">
            <Trash2 aria-hidden size={14} /> Delete
          </button>
        </>}
        {error && <p role="alert" className="px-2 pb-1 pt-2 text-xs text-red-300">{error}</p>}
        </div>
      </details>, target)}
    </>
  )
}
