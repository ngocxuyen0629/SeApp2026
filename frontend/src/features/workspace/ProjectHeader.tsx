import { useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { Check, FileText, Pencil, Trash2, X } from 'lucide-react'
import { deleteProject, describeError, renameProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { formatDate } from '@/lib/labels'
import { useProject } from '@/store/project'
import { OutlineModal } from './OutlineModal'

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
  const [outline, setOutline] = useState(false)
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
    <>
    <header className="hero-wash mx-3 mb-3 flex shrink-0 flex-wrap items-start gap-x-4 gap-y-2 rounded-2xl border border-line px-5 py-3 lg:mx-5">
      <div className="min-w-0 flex-1 basis-72">
        {editing ? (
          <div className="flex items-center gap-1.5">
            <label htmlFor="project-title" className="sr-only">Project title</label>
            <input id="project-title" value={draft} maxLength={255} autoFocus onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false) }}
              className="min-w-0 flex-1 rounded-lg border border-line-strong bg-sunken px-3 py-1.5 text-lg text-ink outline-none focus:border-brand" />
            <button type="button" onClick={save} aria-label="Save title" className="inline-flex size-9 items-center justify-center rounded-full text-brand hover:bg-sunken"><Check aria-hidden size={16} /></button>
            <button type="button" onClick={() => setEditing(false)} aria-label="Cancel" className="inline-flex size-9 items-center justify-center rounded-full text-ink-soft hover:bg-sunken"><X aria-hidden size={16} /></button>
          </div>
        ) : (
          <h1 className="truncate font-display text-[1.5rem] leading-tight tracking-[-0.01em] text-ink lg:text-[1.75rem]" title={title}>{title}</h1>
        )}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.8rem] text-ink-soft">
          {originalIdea && originalIdea !== title && <span className="line-clamp-1 max-w-[40rem]">{originalIdea}</span>}
          {domain && <span className="rounded-full bg-sunken px-2 py-px text-[0.7rem] text-ink-soft">{domain}</span>}
          <span className="text-ink-faint">Updated {formatDate(updatedAt)}</span>
        </p>
        {error && <p role="alert" className="mt-1 text-xs text-bad">{error}</p>}
      </div>
      {!editing && (
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => setOutline(true)}
            className="btn-aurora inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[0.8rem] font-semibold">
            <FileText aria-hidden size={14} /> Generate outline
          </button>
          <button type="button" onClick={() => { setDraft(title); setEditing(true) }} aria-label="Rename project"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3.5 text-[0.8rem] font-medium text-ink transition-colors hover:border-brand hover:bg-brand-soft hover:text-brand">
            <Pencil aria-hidden size={14} /> Rename
          </button>
          <button type="button" onClick={remove} aria-label="Delete project"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3.5 text-[0.8rem] font-medium text-ink transition-colors hover:border-bad/40 hover:bg-bad-bg hover:text-bad">
            <Trash2 aria-hidden size={14} /> Delete
          </button>
        </div>
      )}
    </header>
      {outline && <OutlineModal bundle={bundle} onClose={() => setOutline(false)} />}
    </>
  )
}
