import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { Send, Sparkles } from 'lucide-react'
import { useProject } from '@/store/project'
import { ClarifyAgent, isClarifying } from './ClarifyAgent'
import { AgentExplanation, AgentText } from './AgentText'
import type { ResultsTab } from '@/api/client'
import { useSlashCommands } from './SlashCommands'

function Avatar() {
  return (
    <span aria-hidden className="bg-brand mr-2.5 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-white">
      <Sparkles size={14} />
    </span>
  )
}

function Conversation({ onSend, onOpenTool, children }: { onSend: (text: string) => void; onOpenTool?: (tab: ResultsTab) => void; children?: ReactNode }) {
  const { bundle, thinking } = useProject()
  const messages = bundle?.messages ?? []
  const [draft, setDraft] = useState('')
  const commands = useSlashCommands({ value: draft, onChange: setDraft, onOpen: onOpenTool, disabled: thinking })
  const end = useRef<HTMLDivElement>(null)
  const hasResults = !!children
  useEffect(() => {
    const scroller = end.current?.closest<HTMLElement>('[data-chat-scroll]')
    if (hasResults || !scroller) return
    const reports = scroller.querySelectorAll<HTMLElement>('[data-report-turn]')
    const report = messages.at(-1)?.resultTab ? reports.item(reports.length - 1) : null
    if (report) scroller.scrollTop += report.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16
    else scroller.scrollTop = scroller.scrollHeight
  }, [messages, thinking, hasResults])

  const last = messages[messages.length - 1]
  const options = last?.role === 'agent' && !thinking ? last.options : undefined
  const send = (text: string) => { if (text.trim() && !thinking) { onSend(text.trim()); setDraft('') } }
  const submit = (e: FormEvent) => { e.preventDefault(); if (!commands.submit()) send(draft) }

  return (
    <div className="flex h-full min-h-0 flex-col">

      <div data-chat-scroll className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 lg:px-6" aria-live="polite">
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
        {messages.map((m) => (
          <div key={m.id} data-report-turn={m.resultTab ? '' : undefined} className={clsx('agent-turn flex', m.role === 'user' && 'justify-end')}>
            {m.role === 'agent' && <Avatar />}
            <div className={m.role === 'user' ? 'bg-brand max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md px-4 py-2.5 text-sm font-medium leading-relaxed text-white' : 'min-w-0 flex-1 py-1 text-base text-ink'}>
              {m.role === 'agent' ? <AgentText text={m.text} /> : m.text}
              {m.explain && <AgentExplanation text={m.explain} />}
              {m.resultTab && onOpenTool && <button type="button" onClick={() => onOpenTool(m.resultTab!)} className="mt-3 min-h-10 rounded-lg border border-line px-3 text-xs text-brand hover:bg-sunken">Xem chi tiết hiện tại / kiểm chứng</button>}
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
                  className="rounded-full border border-brand/30 bg-brand-soft px-3.5 py-1.5 text-sm text-brand transition-[transform,background-color,color] duration-200 hover:-translate-y-0.5 hover:bg-brand hover:text-ink active:scale-95">
                  {o}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div ref={end} />
        {children}
      </div>
      </div>

      <form onSubmit={submit} className="chat-reading-width shrink-0 pb-3 lg:pb-5">
        <div className="chat-composer relative">
          {commands.menu}
          <div className="flex items-end gap-2 p-1.5">
            <label htmlFor="msg" className="sr-only">Message</label>
            <textarea id="msg" rows={1} value={draft} {...commands.inputProps}
              onKeyDown={(e) => { if (commands.onKeyDown(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!commands.submit()) send(draft) } }}
              placeholder="Nhắn tin, hoặc gõ / để mở công cụ…"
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
export function ChatPanel({ onSend, onOpenTool, children }: { onSend: (text: string) => void; onOpenTool?: (tab: ResultsTab) => void; children?: ReactNode }) {
  const { bundle } = useProject()
  return bundle && isClarifying(bundle) ? <ClarifyAgent onSend={onSend} onOpenTool={onOpenTool}>{children}</ClarifyAgent> : <Conversation onSend={onSend} onOpenTool={onOpenTool}>{children}</Conversation>
}
