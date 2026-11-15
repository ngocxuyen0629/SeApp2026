import { Fragment, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import clsx from 'clsx'
import { CircleCheck, Search, Send, Sparkles } from 'lucide-react'
import { useProject } from '@/store/project'
import { ClarifyAgent, isClarifying } from './ClarifyAgent'
import { AgentText } from './AgentText'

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
  // A clarifying question's quick replies no longer apply here: the profile is confirmed and edits go through it.
  const options = last?.role === 'agent' && !last.clarify && !thinking ? last.options : undefined
  // The confirmed profile closes the clarifying conversation; mark the hand-over right after it.
  const lastClarify = messages.reduce((at, m, i) => (m.clarify ? i : at), -1)
  const noPapers = (bundle?.papers.length ?? 0) === 0
  const send = (text: string) => { if (text.trim() && !thinking) { onSend(text.trim()); setDraft('') } }
  const submit = (e: FormEvent) => { e.preventDefault(); send(draft) }

  return (
    <div className="flex h-full min-h-0 flex-col">

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 lg:px-6" aria-live="polite">
      <div className="mx-auto w-full max-w-3xl space-y-6">
        {messages.length === 0 && !thinking && (
          <div className="mx-auto mt-10 flex max-w-sm flex-col items-center text-center">
            <Avatar />
            <p className="mt-3 font-display text-2xl text-ink">Let’s sharpen your idea</p>
            <p className="mt-1.5 text-sm text-ink-soft">
              I will ask a few short questions so I can find the right papers. You can answer “I don’t know yet” to any of them.
            </p>
            <button type="button" onClick={() => send(bundle?.project.originalIdea ?? '')} disabled={!bundle?.project.originalIdea}
              className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold disabled:opacity-40">
              Start with my idea
            </button>
          </div>
        )}
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            <div className={clsx('agent-turn flex', m.role === 'user' && 'justify-end')}>
              {m.role === 'agent' && <Avatar />}
              <div className={m.role === 'user' ? 'bg-brand max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md px-4 py-2.5 text-sm font-medium leading-relaxed text-white' : 'min-w-0 flex-1 py-1 text-base text-ink'}>
                {m.role === 'agent' ? <AgentText text={m.text} /> : m.text}
                {m.explain && <div className="mt-3 text-sm text-ink"><AgentText text={m.explain} /></div>}
              </div>
            </div>
            {i === lastClarify && (
              <div role="note" className="flex flex-col items-center gap-2 py-1 text-center">
                <p className="flex w-full items-center gap-3 text-xs font-medium text-ok">
                  <span aria-hidden className="h-px flex-1 bg-line" />
                  <span className="flex items-center gap-1.5"><CircleCheck aria-hidden size={14} /> Problem profile confirmed</span>
                  <span aria-hidden className="h-px flex-1 bg-line" />
                </p>
                <p className="text-sm text-ink-soft">
                  The clarifying questions are done. To change the profile, edit it in the Profile tab.
                  {noPapers && ' Next step: find papers for it.'}
                </p>
                {noPapers && (
                  <button type="button" onClick={() => send('Find papers')} disabled={thinking}
                    className="btn-aurora inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold text-white disabled:opacity-40">
                    <Search aria-hidden size={13} /> Find papers
                  </button>
                )}
              </div>
            )}
          </Fragment>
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
                  className="rounded-full border border-brand/30 bg-brand-soft px-3.5 py-1.5 text-sm text-brand transition-[transform,background-color,color] duration-200 hover:-translate-y-0.5 hover:bg-brand hover:text-ink active:scale-95">
                  {o}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div ref={end} />
      </div>
      </div>

      <form onSubmit={submit} className="chat-reading-width shrink-0 pb-3 lg:pb-5">
        <div className="chat-composer">
          <div className="flex items-end gap-2 p-1.5">
            <label htmlFor="msg" className="sr-only">Message</label>
            <textarea id="msg" rows={1} value={draft} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft) } }}
              placeholder="Reply, or ask for papers, gaps…"
              className="chat-input" />
            <button type="submit" aria-label="Send" title="Send" disabled={!draft.trim() || thinking}
              className="chat-send">
              <Send aria-hidden size={18} />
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
