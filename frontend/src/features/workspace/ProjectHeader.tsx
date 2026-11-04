import { useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { Check, Pencil, Trash2, X } from 'lucide-react'
import { deleteProject, describeError, renameProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { formatDate } from '@/lib/labels'
import { useProject } from '@/store/project'

/**
 * The project's name and idea, with rename and delete. Deleting asks first because it removes the papers, gaps and
 * history too.
 */
export function ProjectHeader() {
  const { bundle, refresh } = useProject()
  const outlet = useOutletContext<WorkspaceContext | null>()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  if (!bundle) return null
  const { id, title, originalIdea, domain, updatedAt } = bundle.project

  const save = async () => {
    const next = draft.trim()
    if (!next || next === title) { setEditing(false); return }
    try {
      await renameProject(id, next)
      await refresh()
      outlet?.refresh()
      setEditing(false)
      setError(null)
    } catch (e) { setError(describeError(e)) }
  }
  const remove = async () => {
    if (!window.confirm(`Delete “${title}”? Its papers, gaps and history will be removed too.`)) return
    try {
      await deleteProject(id)
      outlet?.refresh()
      navigate('/projects')
    } catch (e) { setError(describeError(e)) }
  }

  return (
    <header className="mx-3 mb-3 flex shrink-0 flex-wrap items-start gap-x-4 gap-y-2 lg:mx-5">
      <div className="min-w-0 flex-1 basis-72">
        {editing ? (
          <div className="flex items-center gap-1.5">
            <label htmlFor="project-title" className="sr-only">Project title</label>
            <input id="project-title" value={draft} maxLength={255} autoFocus onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false) }}
              className="min-w-0 flex-1 rounded-lg border border-white/25 bg-white/8 px-3 py-1.5 text-lg text-white outline-none focus:border-peach" />
            <button type="button" onClick={save} aria-label="Save title" className="inline-flex size-9 items-center justify-center rounded-full text-peach hover:bg-white/10"><Check aria-hidden size={16} /></button>
            <button type="button" onClick={() => setEditing(false)} aria-label="Cancel" className="inline-flex size-9 items-center justify-center rounded-full text-white/60 hover:bg-white/10"><X aria-hidden size={16} /></button>
          </div>
        ) : (
          <h1 className="truncate font-display text-[1.6rem] leading-tight tracking-[-0.01em] text-white lg:text-3xl" title={title}>{title}</h1>
        )}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.8rem] text-white/55">
          {originalIdea && originalIdea !== title && <span className="line-clamp-1 max-w-[40rem]">{originalIdea}</span>}
          {domain && <span className="rounded-full bg-white/10 px-2 py-px text-[0.7rem] text-white/70">{domain}</span>}
          <span className="text-white/40">Updated {formatDate(updatedAt)}</span>
        </p>
        {error && <p role="alert" className="mt-1 text-xs text-red-300">{error}</p>}
      </div>
      {!editing && (
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => { setDraft(title); setEditing(true) }} aria-label="Rename project"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/15 px-3.5 text-[0.8rem] font-medium text-white/80 transition-colors hover:border-white/30 hover:bg-white/8 hover:text-white">
            <Pencil aria-hidden size={14} /> Rename
          </button>
          <button type="button" onClick={remove} aria-label="Delete project"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/15 px-3.5 text-[0.8rem] font-medium text-white/80 transition-colors hover:border-red-300/50 hover:bg-red-400/10 hover:text-red-300">
            <Trash2 aria-hidden size={14} /> Delete
          </button>
        </div>
      )}
    </header>
  )
}
