import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import clsx from 'clsx'
import { ArrowUp, Sparkles } from 'lucide-react'
import { useProject } from '@/store/project'
import { ClarifyAgent, isClarifying } from './ClarifyAgent'

function Avatar() {
  return (
    <span aria-hidden className="bg-brand mr-2.5 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-white">
      <Sparkles size={14} />
    </span>
  )
}

function Conversation({ onSend }: { onSend: (text: string) => void }) {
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

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 lg:px-6" aria-live="polite">
        {messages.length === 0 && !thinking && (
          <div className="mx-auto mt-10 flex max-w-sm flex-col items-center text-center">
            <Avatar />
            <p className="mt-3 font-display text-2xl text-ink">Let’s sharpen your idea</p>
            <p className="mt-1.5 text-sm text-ink-soft">
              I will ask a few short questions so I can find the right papers. You can answer “I don’t know yet” to any of them.
            </p>
            <button type="button" onClick={() => send(bundle?.project.originalIdea ?? '')} disabled={!bundle?.project.originalIdea}
              className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold text-white disabled:opacity-40">
              Start with my idea
            </button>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={clsx('msg-in flex', m.role === 'user' && 'justify-end')}>
            {m.role === 'agent' && <Avatar />}
            <div className={clsx('max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed',
              m.role === 'user' ? 'bg-brand rounded-br-md font-medium text-white' : 'border border-line bg-surface rounded-tl-md text-white')}>
              {m.text}
              {m.explain && <p className="mt-1.5 text-xs text-ink-faint">{m.explain}</p>}
            </div>
          </div>
        ))}
        {thinking && (
          <div className="msg-in flex items-center" role="status" aria-label="The AI is thinking">
            <Avatar />
            <div className="border border-line bg-surface flex gap-1 rounded-2xl rounded-tl-md px-4 py-3.5 text-brand">
              <span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" />
            </div>
          </div>
        )}
        {options && (
          <ul className="flex flex-wrap gap-2 pl-[2.375rem]">
            {options.map((o, i) => (
              <li key={o} className="card-in" style={{ '--i': i } as CSSProperties}>
                <button type="button" onClick={() => send(o)}
                  className="rounded-full border border-brand/30 bg-brand-soft px-3.5 py-1.5 text-sm text-brand transition-[transform,background-color,color] duration-200 hover:-translate-y-0.5 hover:bg-brand hover:text-white active:scale-95">
                  {o}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div ref={end} />
      </div>

      <form onSubmit={submit} className="shrink-0 p-3 lg:px-5 lg:pb-5">
        <div className="rounded-xl border border-line bg-surface transition-[border-color,box-shadow] focus-within:border-brand focus-within:shadow-[0_0_0_4px_rgb(75_91_200/0.12)]">
          <div className="flex items-end gap-2 rounded-xl bg-surface p-1.5">
            <label htmlFor="msg" className="sr-only">Message</label>
            <textarea id="msg" rows={1} value={draft} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft) } }}
              placeholder="Reply, or ask for papers, gaps…"
              className="max-h-32 min-h-10 flex-1 resize-none bg-transparent px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-faint" />
            <button type="submit" aria-label="Send" disabled={!draft.trim() || thinking}
              className="btn-aurora inline-flex size-10 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-30">
              <ArrowUp aria-hidden size={18} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}

/**
 * While the idea is still being clarified the left side is the structured question-and-answer view; afterwards it
 * is the open conversation for commands such as "find papers".
 */
export function ChatPanel({ onSend }: { onSend: (text: string) => void }) {
  const { bundle } = useProject()
  return bundle && isClarifying(bundle) ? <ClarifyAgent onSend={onSend} /> : <Conversation onSend={onSend} />
}
