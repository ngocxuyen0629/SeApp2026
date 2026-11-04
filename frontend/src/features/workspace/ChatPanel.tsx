import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import clsx from 'clsx'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { ArrowUp, Check, Pencil, Sparkles, Trash2, X } from 'lucide-react'
import { deleteProject, describeError, renameProject } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { useProject } from '@/store/project'

function Avatar() {
  return (
    <span aria-hidden className="line-aurora mr-2.5 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-night">
      <Sparkles size={14} />
    </span>
  )
}

/** Project title with rename and delete. Deleting asks first because it removes the papers, gaps and history too. */
function TitleBar({ title }: { title: string }) {
  const { bundle, refresh } = useProject()
  const outlet = useOutletContext<WorkspaceContext | null>()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(title)
  const [error, setError] = useState<string | null>(null)
  const id = bundle?.project.id
  if (!id) return null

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
    <div className="px-5 pb-3 pt-1 max-lg:hidden">
      <div className="flex items-center gap-1.5">
        {editing ? (
          <>
            <label htmlFor="project-title" className="sr-only">Project title</label>
            <input id="project-title" value={draft} maxLength={255} autoFocus onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false) }}
              className="min-w-0 flex-1 rounded-lg border border-white/25 bg-white/8 px-2.5 py-1 text-sm text-white outline-none focus:border-peach" />
            <button type="button" onClick={save} aria-label="Save title" className="inline-flex size-8 items-center justify-center rounded-full text-peach hover:bg-white/10"><Check aria-hidden size={15} /></button>
            <button type="button" onClick={() => setEditing(false)} aria-label="Cancel" className="inline-flex size-8 items-center justify-center rounded-full text-white/60 hover:bg-white/10"><X aria-hidden size={15} /></button>
          </>
        ) : (
          <>
            <h1 className="min-w-0 flex-1 truncate font-sans text-sm font-medium tracking-normal text-white/70">{title}</h1>
            <button type="button" onClick={() => { setDraft(title); setEditing(true) }} aria-label="Rename project" title="Rename"
              className="inline-flex size-8 items-center justify-center rounded-full text-white/45 transition-colors hover:bg-white/10 hover:text-white"><Pencil aria-hidden size={14} /></button>
            <button type="button" onClick={remove} aria-label="Delete project" title="Delete"
              className="inline-flex size-8 items-center justify-center rounded-full text-white/45 transition-colors hover:bg-white/10 hover:text-red-300"><Trash2 aria-hidden size={14} /></button>
          </>
        )}
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-red-300">{error}</p>}
    </div>
  )
}

export function ChatPanel({ title, onSend }: { title: string; onSend: (text: string) => void }) {
  const { bundle, thinking } = useProject()
  const messages = bundle?.messages ?? []
  const [draft, setDraft] = useState('')
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }) }, [messages.length, thinking])

  const last = messages[messages.length - 1]
  const options = last?.role === 'agent' && !thinking ? last.options : undefined
  const send = (text: string) => { if (text.trim() && !thinking) { onSend(text.trim()); setDraft('') } }
  const submit = (e: FormEvent) => { e.preventDefault(); send(draft) }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitleBar title={title} />

      <div className="scroll-dark min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 lg:px-6" aria-live="polite">
        {messages.length === 0 && !thinking && (
          <div className="mx-auto mt-10 flex max-w-sm flex-col items-center text-center">
            <Avatar />
            <p className="mt-3 font-display text-2xl text-white">Let’s sharpen your idea</p>
            <p className="mt-1.5 text-sm text-white/60">
              I will ask a few short questions so I can find the right papers. You can answer “I don’t know yet” to any of them.
            </p>
            <button type="button" onClick={() => send(bundle?.project.originalIdea ?? '')} disabled={!bundle?.project.originalIdea}
              className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold text-night disabled:opacity-40">
              Start with my idea
            </button>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={clsx('msg-in flex', m.role === 'user' && 'justify-end')}>
            {m.role === 'agent' && <Avatar />}
            <div className={clsx('max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed',
              m.role === 'user' ? 'line-aurora rounded-br-md font-medium text-night' : 'glass rounded-tl-md text-white/90')}>
              {m.text}
              {m.explain && <p className="mt-1.5 text-xs text-white/50">{m.explain}</p>}
            </div>
          </div>
        ))}
        {thinking && (
          <div className="msg-in flex items-center" role="status" aria-label="The AI is thinking">
            <Avatar />
            <div className="glass flex gap-1 rounded-2xl rounded-tl-md px-4 py-3.5 text-peach">
              <span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" />
            </div>
          </div>
        )}
        {options && (
          <ul className="flex flex-wrap gap-2 pl-[2.375rem]">
            {options.map((o, i) => (
              <li key={o} className="card-in" style={{ '--i': i } as CSSProperties}>
                <button type="button" onClick={() => send(o)}
                  className="rounded-full border border-peach/40 bg-peach/10 px-3.5 py-1.5 text-sm text-peach transition-[transform,background-color,color] duration-200 hover:-translate-y-0.5 hover:bg-peach hover:text-night active:scale-95">
                  {o}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div ref={end} />
      </div>

      <form onSubmit={submit} className="shrink-0 p-3 lg:px-5 lg:pb-5">
        <div className="glow-ring">
          <div className="flex items-end gap-2 rounded-[1.2rem] bg-night p-1.5">
            <label htmlFor="msg" className="sr-only">Message</label>
            <textarea id="msg" rows={1} value={draft} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft) } }}
              placeholder="Reply, or ask for papers, gaps…"
              className="max-h-32 min-h-10 flex-1 resize-none bg-transparent px-3 py-2 text-sm text-white outline-none placeholder:text-white/35" />
            <button type="submit" aria-label="Send" disabled={!draft.trim() || thinking}
              className="btn-aurora inline-flex size-10 shrink-0 items-center justify-center rounded-full text-night disabled:opacity-30">
              <ArrowUp aria-hidden size={18} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
