import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { Check, ChevronDown, Send, Sparkles } from 'lucide-react'
import { useProject } from '@/store/project'
import { describeError } from '@/api/client'
import { AgentText } from './AgentText'
import type { ResultsTab } from '@/api/client'
import { useSlashCommands } from './SlashCommands'
import { BusyNotice } from './shared'

function Avatar() {
  return (
    <span aria-hidden className="bg-brand mr-2.5 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-white">
      <Sparkles size={14} />
    </span>
  )
}

function loadDraft(projectId: string | undefined): string {
  try { return localStorage.getItem(`seapp.draft.${projectId}`) ?? '' } catch { return '' }
}

export function ChatPanel({ onSend, onOpenTool, onStartIdea, retryStart, children }: {
  onSend: (text: string, gapId?: string) => void
  onOpenTool?: (tab: ResultsTab, focusContent?: boolean) => void
  onStartIdea?: () => void
  retryStart?: boolean
  children?: ReactNode
}) {
  const { bundle, thinking, liveReply, retryClarification, cancelClarification, automaticSearchError, retryAutomaticSearch } = useProject()
  const messages = bundle?.messages ?? []
  const clarifying = !!bundle && bundle.project.stages?.find((s) => s.id === 'clarify')?.status !== 'completed'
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
  const commands = useSlashCommands({ value: draft, onChange: setDraft, onOpen: onOpenTool, disabled: thinking || !!pendingTurn })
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
  const latestGapReport = messages.slice().reverse().find((message) => message.resultTab === 'gaps')
  const reviewing = clarifying && !thinking && !pendingTurn && (bundle?.profileMeta?.canConfirm || (last?.role === 'user' && messages.some((m) => m.role === 'agent')))
  const send = (text: string, gapId?: string) => {
    if (text.trim() && !thinking && !pendingTurn) {
      if (gapId) onSend(text, gapId)
      else onSend(text)
      setDraft('')
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (!commands.submit()) send(draft.trim()) }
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
              I will ask a few short questions so I can find the right papers. You can answer “I don’t know yet” to any of them.
            </p>
            <button type="button" onClick={onStartIdea ?? (() => send(bundle?.project.originalIdea.trim() ?? ''))} disabled={!bundle?.project.originalIdea}
              className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold disabled:opacity-40">
              {retryStart ? 'Thử lại lượt đầu' : 'Start with my idea'}
            </button>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} data-report-turn={m.resultTab ? '' : undefined} className={clsx('agent-turn flex', m.role === 'user' && 'justify-end')}>
            {m.role === 'agent' && <Avatar />}
            <div className={m.role === 'user' ? 'bg-brand max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md px-4 py-2.5 text-sm font-medium leading-relaxed text-white' : 'min-w-0 flex-1 py-1 text-base text-ink'}>
              {m.role === 'agent' ? <AgentText text={m.explain && !m.text.includes(m.explain) ? `${m.explain}\n\n${m.text}` : m.text}
                options={m === last && !thinking ? undefined : m.options} evidenceReferences={m.evidenceReferences} /> : m.text}
              {m === last && m.role === 'agent' && !thinking && !!m.options?.length && (
                <ul className="mt-3 flex flex-wrap gap-2" aria-label="Gợi ý trả lời">
                  {m.options.map((option) => <li key={option} className="max-w-full">
                    <button type="button" disabled={!!pendingTurn} onClick={() => send(option)}
                      className="min-h-10 whitespace-pre-wrap break-words rounded-lg border border-brand/30 bg-brand-soft px-3 py-1 text-left text-xs font-medium text-brand hover:underline disabled:opacity-50">{option}</button>
                  </li>)}
                </ul>
              )}
              {m === last && !!m.gapOptions?.length && <ul className="mt-3 flex flex-wrap gap-2" aria-label="Kiểm chứng gap">
                {m.gapOptions.map((gap) => {
                  const label = `Kiểm chứng: ${gap.title}`
                  return <li key={gap.id}><button type="button" disabled={thinking || !!pendingTurn}
                    onClick={() => send(label, gap.id)}
                    className="min-h-10 rounded-lg border border-brand/30 bg-brand-soft px-3 py-1 text-left text-xs font-medium text-brand hover:underline disabled:opacity-50">{label}</button></li>
                })}
              </ul>}
              {m.resultTab && onOpenTool && <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => onOpenTool(m.resultTab!, m.resultTab === 'gaps' || m.resultTab === 'directions')} className="min-h-10 rounded-lg border border-line px-3 text-xs text-brand hover:bg-sunken">
                  {m.resultTab === 'gaps' ? 'Mở tab Gaps' : m.resultTab === 'papers' ? 'Mở danh sách bài báo'
                    : m.resultTab === 'directions' ? 'Mở tab Directions' : 'Mở tab Compare'}
                </button>
                {m === latestGapReport && !!bundle?.directions?.length && <button type="button" onClick={() => onOpenTool('directions', true)}
                  className="min-h-10 rounded-lg border border-line px-3 text-xs text-brand hover:bg-sunken">Mở tab Directions</button>}
              </div>}
            </div>
          </div>
        ))}
        {automaticSearchError && <div role="alert" className="rounded-lg border border-line bg-surface p-3 text-sm">
          <p>{automaticSearchError}</p>
          <button type="button" disabled={thinking} onClick={() => void retryAutomaticSearch()}
            className="mt-2 min-h-10 rounded-lg border border-line px-3 text-brand">Retry paper search</button>
        </div>}
        {thinking && liveReply && (
          <div className="flex items-start">
            <Avatar />
            <div className="min-w-0 flex-1 py-1">
              <div className="mb-2 rounded-xl border border-line bg-sunken px-3 py-2">
                {liveReply.scope === 'clarification' && liveReply.steps.length > 1 && (
                  <ol aria-label="Các bước đã chạy" className="mb-1 space-y-1 text-xs text-ink-soft">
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
                      Các bước vừa chạy
                    </summary>
                    <ol className="mt-1 list-disc space-y-1 pl-4">
                      {liveReply.steps.slice(0, -1).map((step, index) => <li key={index}>{step}</li>)}
                    </ol>
                  </details>
                )}
              </div>
              <div aria-live="off">
                {liveText && <p className="mb-1 text-xs text-ink-soft">Bản nháp đang viết</p>}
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
            <p>Lượt trả lời trước bị gián đoạn ở bước {pendingTurn.phase.toLowerCase()}. Thử lại hoặc hủy lượt trước khi gửi tiếp.</p>
            {recoveryError && <p className="mt-1 text-warn">{recoveryError}</p>}
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => recover('retry')} disabled={thinking} className="rounded-full bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">Try again</button>
              <button type="button" onClick={() => recover('cancel')} disabled={thinking} className="rounded-full border border-line px-3 py-1.5 text-xs font-medium disabled:opacity-40">Cancel turn</button>
            </div>
          </div>
        )}
        {reviewing && (
          <div className="text-sm text-ink-soft" role="status">
            {(!bundle?.profileMeta?.canConfirm || !onOpenTool) && <p>{bundle?.profileMeta?.canConfirm
              ? 'Hồ sơ đã đủ thông tin. Mở Understand để xác nhận phạm vi tìm tài liệu.'
              : 'Kiểm tra hồ sơ trong Understand để biết còn điểm nào cần làm rõ. Bạn vẫn có thể bổ sung ý tưởng trong chat.'}</p>}
            {onOpenTool && <button type="button" onClick={() => onOpenTool('profile')} className="mt-2 min-h-10 rounded-lg border border-line px-3 text-xs text-brand hover:bg-sunken">Mở Understand</button>}
          </div>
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
            <textarea id="msg" rows={1} value={draft} disabled={!!pendingTurn} {...commands.inputProps}
              onKeyDown={(e) => { if (commands.onKeyDown(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!commands.submit()) send(draft.trim()) } }}
              placeholder="Nhắn tin, hoặc gõ / để mở công cụ…"
              className="chat-input" />
            <button type="submit" aria-label="Send" title="Send" disabled={!draft.trim() || thinking || !!pendingTurn}
              className="chat-send">
              <Send aria-hidden size={18} />
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
