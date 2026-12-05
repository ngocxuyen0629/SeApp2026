import { useEffect, useRef, useState, type FormEvent } from 'react'
import clsx from 'clsx'
import { Check, ChevronDown, Send, Sparkles } from 'lucide-react'
import { useProject } from '@/store/project'
import { describeError } from '@/api/client'
import { AgentText } from './AgentText'
import { BusyNotice } from './shared'

function Avatar() {
  return (
    <span aria-hidden className="bg-brand mr-2.5 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-white">
      <Sparkles size={14} />
    </span>
  )
}

/** What the AI was doing when a clarification turn was interrupted. */
const PHASE: Record<string, string> = { ANALYZE: 'while reading your answer', COMPOSE: 'while writing its reply' }

function loadDraft(projectId: string | undefined): string {
  try { return localStorage.getItem(`seapp.draft.${projectId}`) ?? '' } catch { return '' }
}

/**
 * The clarifying conversation, shown beside the profile in the Clarify tab. Workflow steps (search, compare, gaps,
 * directions) run from their own tabs: their requests and saved reports stay out of this chat.
 */
export function ChatPanel({ onSend, onStartIdea, retryStart }: {
  onSend: (text: string) => void
  onStartIdea?: () => void
  retryStart?: boolean
}) {
  const { bundle, thinking: busy, liveReply, retryClarification, cancelClarification } = useProject()
  const clarifying = !!bundle && bundle.project.stages?.find((s) => s.id === 'clarify')?.status !== 'completed'
  // Saved reports and tagged workflow turns stay out. An untagged request is still pending: once clarification is
  // done, a request in flight is a workflow step, so it stays out too.
  const messages = (bundle?.messages ?? []).filter((m) => !m.resultTab && (m.clarification ?? !(busy && !clarifying && m.role === 'user')))
  // Only clarification work shows as "thinking" here; a workflow step shows its progress above the tabs.
  const thinking = busy && (clarifying || liveReply?.scope === 'clarification')
  const projectId = bundle?.project.id
  const pendingTurn = clarifying ? bundle?.clarification?.pendingTurn : null
  const [draft, setDraft] = useState(() => clarifying ? loadDraft(projectId) : '')
  const [recoveryError, setRecoveryError] = useState('')
  useEffect(() => {
    if (!clarifying || !projectId) return
    try {
      if (draft) localStorage.setItem(`seapp.draft.${projectId}`, draft)
      else localStorage.removeItem(`seapp.draft.${projectId}`)
    } catch { /* Storage may be unavailable in private mode. */ }
  }, [draft, clarifying, projectId])
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const scroller = end.current?.closest<HTMLElement>('[data-chat-scroll]')
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  }, [messages.length, thinking])

  useEffect(() => {
    const scroller = end.current?.closest<HTMLElement>('[data-chat-scroll]')
    if (liveReply && scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160) {
      scroller.scrollTop = scroller.scrollHeight
    }
  }, [liveReply])

  const liveText = liveReply?.text ?? ''
  const paragraphEnd = liveText.lastIndexOf('\n\n')
  const completed = paragraphEnd < 0 ? '' : liveText.slice(0, paragraphEnd)
  const writing = paragraphEnd < 0 ? liveText : liveText.slice(paragraphEnd + 2)
  const last = messages[messages.length - 1]
  const reviewing = clarifying && !thinking && !pendingTurn && (bundle?.profileMeta?.canConfirm || (last?.role === 'user' && messages.some((m) => m.role === 'agent')))
  const send = (text: string) => {
    if (text.trim() && !busy && !pendingTurn) {
      onSend(text)
      setDraft('')
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); send(draft.trim()) }
  const recover = async (action: 'retry' | 'cancel') => {
    setRecoveryError('')
    try {
      if (action === 'retry') await retryClarification(pendingTurn!.clientTurnId)
      else await cancelClarification()
    } catch (error) { setRecoveryError(describeError(error)) }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">

      <div data-chat-scroll className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 lg:px-6" aria-live="polite">
      <div className="mx-auto w-full max-w-3xl space-y-6">
        {messages.length === 0 && !thinking && !pendingTurn && (
          <div className="mx-auto mt-10 flex max-w-sm flex-col items-center text-center">
            <Avatar />
            <p className="mt-3 font-display text-2xl text-ink">Let’s sharpen your idea</p>
            <p className="mt-1.5 text-sm text-ink-soft">
              I will ask a few short questions so I can find the right papers. You can answer “I’m not sure” to any of them.
            </p>
            <button type="button" onClick={onStartIdea ?? (() => send(bundle?.project.originalIdea.trim() ?? ''))} disabled={!bundle?.project.originalIdea}
              className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold disabled:opacity-40">
              {retryStart ? 'Try again with my idea' : 'Start with my idea'}
            </button>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={clsx('agent-turn flex', m.role === 'user' && 'justify-end')}>
            {m.role === 'agent' && <Avatar />}
            <div className={m.role === 'user' ? 'bg-brand max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md px-4 py-2.5 text-sm font-medium leading-relaxed text-white' : 'min-w-0 flex-1 py-1 text-base text-ink'}>
              {m.role === 'agent' ? <AgentText text={m.explain && !m.text.includes(m.explain) ? `${m.explain}\n\n${m.text}` : m.text}
                options={m === last && !thinking ? undefined : m.options} evidenceReferences={m.evidenceReferences} /> : m.text}
              {m === last && m.role === 'agent' && !thinking && !!m.options?.length && (
                <ul className="mt-3 flex flex-wrap gap-2" aria-label="Suggested replies">
                  {m.options.map((option) => <li key={option} className="max-w-full">
                    <button type="button" disabled={!!pendingTurn} onClick={() => send(option)}
                      className="min-h-10 whitespace-pre-wrap break-words rounded-lg border border-brand/30 bg-brand-soft px-3 py-1 text-left text-xs font-medium text-brand hover:underline disabled:opacity-50">{option}</button>
                  </li>)}
                </ul>
              )}
            </div>
          </div>
        ))}
        {thinking && liveReply && (
          <div className="flex items-start">
            <Avatar />
            <div className="min-w-0 flex-1 py-1">
              <div className="mb-2 rounded-xl border border-line bg-sunken px-3 py-2">
                {liveReply.scope === 'clarification' && liveReply.steps.length > 1 && (
                  <ol aria-label="Steps completed" className="mb-1 space-y-1 text-xs text-ink-soft">
                    {liveReply.steps.slice(0, -1).map((step, index) => (
                      <li key={index} className="flex items-center gap-2">
                        <Check aria-hidden="true" className="size-2 shrink-0" />
                        {step}
                      </li>
                    ))}
                  </ol>
                )}
                <div role="status" className="flex items-center gap-2 text-sm font-medium text-brand">
                  <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-brand motion-safe:animate-pulse" />
                  {liveReply.status}
                </div>
                {liveReply.scope !== 'clarification' && liveReply.steps.length > 1 && (
                  <details className="group mt-1 text-xs text-ink-soft">
                    <summary className="inline-flex cursor-pointer items-center gap-1 rounded py-1">
                      <ChevronDown aria-hidden="true" size={12} className="group-open:rotate-180" />
                      Steps so far
                    </summary>
                    <ol className="mt-1 list-disc space-y-1 pl-4">
                      {liveReply.steps.slice(0, -1).map((step, index) => <li key={index}>{step}</li>)}
                    </ol>
                  </details>
                )}
              </div>
              <div aria-live="off">
                {liveText && <p className="mb-1 text-xs text-ink-soft">Writing a reply…</p>}
                {completed && <AgentText text={completed} />}
                {writing && <p className="whitespace-pre-wrap break-words text-base leading-relaxed text-ink">{writing}</p>}
              </div>
            </div>
          </div>
        )}
        {thinking && !liveReply && (
          <div className="msg-in flex items-center" role="status" aria-label="The AI is thinking">
            <Avatar />
            <div className="border border-line bg-surface flex gap-1 rounded-2xl rounded-tl-md px-4 py-3.5 text-brand">
              <span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" />
            </div>
          </div>
        )}
        <BusyNotice active={thinking} after={12} />
        {pendingTurn && (
          <div className="rounded-xl border border-warn/30 bg-warn-bg px-3 py-3 text-sm text-ink" role="alert">
            <p>The AI stopped {PHASE[pendingTurn.phase] ?? `at the ${pendingTurn.phase.toLowerCase()} step`}, so your last message has no reply yet. Try again, or cancel that turn before you send another message.</p>
            {recoveryError && <p className="mt-1 text-warn">{recoveryError}</p>}
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => recover('retry')} disabled={thinking} className="rounded-full bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">Try again</button>
              <button type="button" onClick={() => recover('cancel')} disabled={thinking} className="rounded-full border border-line px-3 py-1.5 text-xs font-medium disabled:opacity-40">Cancel turn</button>
            </div>
          </div>
        )}
        {reviewing && (
          <div className="text-sm text-ink-soft" role="status">
            <p>{bundle?.profileMeta?.canConfirm
              ? 'Your research profile has enough detail now. Review it on the right, then press “Confirm & find papers”.'
              : 'Your research profile shows what still needs clarifying. You can keep adding to your idea here.'}</p>
          </div>
        )}
        <div ref={end} />
      </div>
      </div>

      {!clarifying ? <p className="chat-reading-width shrink-0 pb-3 text-center text-xs text-ink-faint lg:pb-5">
        Your profile is confirmed, so this conversation is closed. The next steps run in their own tabs: Papers, Compare, Gaps and Directions.
      </p> : <form onSubmit={submit} className="chat-reading-width shrink-0 pb-3 lg:pb-5">
        <div className="chat-composer relative">
          <div className="flex items-end gap-2 p-1.5">
            <label htmlFor="msg" className="sr-only">Message</label>
            <textarea id="msg" rows={1} value={draft} disabled={!!pendingTurn}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft.trim()) } }}
              placeholder="Answer, or add more about your idea…"
              className="chat-input" />
            <button type="submit" aria-label="Send" title="Send" disabled={!draft.trim() || busy || !!pendingTurn}
              className="chat-send">
              <Send aria-hidden size={18} />
            </button>
          </div>
        </div>
      </form>}
    </div>
  )
}
