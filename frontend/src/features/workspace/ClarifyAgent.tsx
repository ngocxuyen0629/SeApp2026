import { useEffect, useRef, useState, type FormEvent } from 'react'
import clsx from 'clsx'
import { Check, ChevronDown, CircleAlert, CircleHelp, Quote, RotateCcw, Save, Send, Sparkles, X } from 'lucide-react'
import { fieldName } from '@/api/mappers'
import { useProject } from '@/store/project'
import type { ChatMessage, ProjectBundle } from '@/types'

/** The clarifying step is open until the user has confirmed the problem profile. */
export function isClarifying(bundle: ProjectBundle): boolean {
  return bundle.project.stages.find((s) => s.id === 'clarify')?.status !== 'completed'
}

interface Answered { question: ChatMessage; answer: ChatMessage }

/**
 * The conversation as questions and answers: an answered question is a collapsed line, the open one is a card with
 * the reason it is being asked and quick replies. [seed, [q1, a1], [q2, a2], ..., open question]
 */
export function splitConversation(messages: ChatMessage[]): { seed: ChatMessage | null; answered: Answered[]; open: ChatMessage | null } {
  const list = messages.filter((m) => !m.error)
  const seed = list[0]?.role === 'user' ? list.shift()! : null
  const answered: Answered[] = []
  let open: ChatMessage | null = null
  for (let i = 0; i < list.length; i++) {
    const m = list[i]
    if (m.role !== 'agent') continue
    const reply = list[i + 1]
    if (reply?.role === 'user') { answered.push({ question: m, answer: reply }); i++ } else open = m
  }
  return { seed, answered, open }
}

const short = (text: string, max = 78) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`
}

const REASON: Record<string, string> = { MISSING: 'Missing', UNCONFIRMED: 'Needs your confirmation', CONFLICT: 'Conflict' }

function loadDraft(projectId: string): string {
  try { return localStorage.getItem(`seapp.draft.${projectId}`) ?? '' } catch { return '' }
}
function storeDraft(projectId: string, text: string) {
  try { if (text) localStorage.setItem(`seapp.draft.${projectId}`, text); else localStorage.removeItem(`seapp.draft.${projectId}`) } catch { /* private mode */ }
}

/**
 * The left side of the clarifying step: the idea the user started from, the questions already answered, the question
 * that is open now and a box to answer it.
 */
export function ClarifyAgent({ onSend }: { onSend: (text: string) => void }) {
  const { bundle, thinking, resolveStuckTurn } = useProject()
  const b = bundle!
  const projectId = b.project.id
  const { seed, answered, open } = splitConversation(b.messages)
  const [draft, setDraft] = useState(() => loadDraft(projectId))
  const [saved, setSaved] = useState(false)
  const [resolveError, setResolveError] = useState<string | null>(null)
  const last = b.messages.at(-1)
  const notice = last?.error ? last.text : null
  const stuck = b.clarification?.stuckTurn ?? null
  const resolve = async (how: 'retry' | 'cancel') => {
    setResolveError(null)
    setResolveError(await resolveStuckTurn(how))
  }
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }) }, [b.messages.length, thinking])

  const meta = b.profileMeta
  const pending = b.clarification?.pending
  const reviewing = !open && answered.length > 0
  const step = (!seed && !open) ? 1 : meta?.canConfirm ? 3 : 2

  const send = (text: string) => {
    if (!text.trim() || thinking || stuck) return
    onSend(text.trim())
    setDraft('')
    storeDraft(projectId, '')
    setSaved(false)
  }
  const submit = (e: FormEvent) => { e.preventDefault(); send(draft) }
  const save = () => { storeDraft(projectId, draft); setSaved(true) }

  return (
    <div className="flex h-full min-h-0 flex-col">
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3 lg:px-5">
      <ol aria-label="Clarifying steps" className="flex shrink-0 flex-wrap gap-2">
        {[
          { n: 1, label: 'Start', sub: 'Your idea' },
          { n: 2, label: 'Questions', sub: answered.length ? `${answered.length} answered` : 'Not started' },
          { n: 3, label: 'Confirm', sub: meta?.canConfirm ? 'Ready' : 'Review profile' },
        ].map((s) => (
          <li key={s.n} aria-current={step === s.n ? 'step' : undefined}
            className={clsx('flex min-w-0 flex-1 items-center gap-2 rounded-xl border px-3 py-2 text-xs',
              step === s.n ? 'border-brand/30 bg-brand-soft text-ink' : step > s.n ? 'border-line bg-sunken text-ink-soft' : 'border-line text-ink-faint')}>
            <span aria-hidden className={clsx('flex size-5 shrink-0 items-center justify-center rounded-full text-[0.65rem] font-semibold',
              step > s.n ? 'bg-brand text-white' : step === s.n ? 'border border-brand text-brand' : 'border border-line-strong')}>
              {step > s.n ? <Check size={11} strokeWidth={3} /> : s.n}
            </span>
            <span className="min-w-0"><span className="block truncate font-medium">{s.label}</span><span className="block truncate text-[0.65rem] opacity-70">{s.sub}</span></span>
          </li>
        ))}
      </ol>

      <section aria-label="Starting idea" className="border border-line bg-surface shrink-0 rounded-2xl p-4">
        <p className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint">Starting idea</p>
        <blockquote className="mt-2 flex gap-2.5 text-[0.95rem] italic leading-relaxed text-ink">
          <Quote aria-hidden size={16} className="mt-1 shrink-0 text-brand" />
          <span>{seed?.text ?? b.project.originalIdea}</span>
        </blockquote>
      </section>

      <section aria-label="AI clarification agent" className="border border-line bg-surface shrink-0 rounded-2xl p-4">
        <div className="flex items-start gap-3">
          <span aria-hidden className="bg-grad flex size-9 shrink-0 items-center justify-center rounded-xl shadow-[0_6px_14px_-6px_rgb(75_91_200/0.7)]"><Sparkles size={16} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="font-sans text-base font-semibold tracking-normal text-ink">Clarification agent</h2>
            <p className="text-xs text-ink-soft">A few short questions to turn your idea into a profile the search can use. “I don’t know yet” is always fine.</p>
          </div>
          <span className="shrink-0 rounded-full bg-sunken px-2.5 py-0.5 text-[0.7rem] text-ink-soft">{meta?.status === 'CLARIFIED' ? 'Confirmed' : 'In progress'}</span>
        </div>

        {answered.length > 0 && (
          <ul className="mt-3 space-y-1.5">
            {answered.map(({ question, answer }, i) => (
              <li key={question.id}>
                <details className="group rounded-xl border border-line bg-sunken">
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-[0.82rem] text-ink marker:hidden">
                    <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand"><Check size={11} strokeWidth={3} /></span>
                    <span className="min-w-0 flex-1 truncate"><span className="text-ink-faint">Question {i + 1}</span> · {short(question.text)}</span>
                    <ChevronDown aria-hidden size={15} className="shrink-0 text-ink-faint transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="space-y-2 border-t border-line px-3 py-2.5 text-[0.82rem]">
                    <p className="text-ink-soft">{question.text}</p>
                    <p className="rounded-lg bg-brand-soft px-3 py-2 text-ink"><span className="mr-1.5 font-mono text-[0.65rem] uppercase tracking-[0.06em] text-brand">You</span>{answer.text}</p>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}

        {thinking && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-line px-3 py-3 text-sm text-ink-soft" role="status" aria-label="The AI is thinking">
            <span className="flex gap-1 text-brand"><span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" /></span>
            Thinking about your answer
          </div>
        )}

        {(stuck || notice) && !thinking && (
          <div role="alert" className="mt-3 rounded-xl border border-warn/30 bg-warn-bg px-3.5 py-3 text-sm text-ink">
            <p className="flex gap-2 font-medium">
              <CircleAlert aria-hidden size={16} className="mt-0.5 shrink-0 text-warn" />
              {stuck ? 'The AI could not finish working on your last message.' : notice}
            </p>
            {stuck && (
              <>
                <p className="mt-1 pl-6 text-xs text-ink-soft">
                  Try it again, or discard that message and write a new one.{notice ? ` (${notice})` : ''}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2 pl-6">
                  <button type="button" onClick={() => resolve('retry')}
                    className="btn-aurora inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-white">
                    <RotateCcw aria-hidden size={13} /> Try again
                  </button>
                  <button type="button" onClick={() => resolve('cancel')}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-xs font-medium text-ink hover:border-line-strong">
                    <X aria-hidden size={13} /> Discard message
                  </button>
                </div>
              </>
            )}
            {resolveError && <p className="mt-2 pl-6 text-xs text-warn">{resolveError}</p>}
          </div>
        )}

        {open && !thinking && (
          <article aria-label="Open question" className="mt-3 rounded-2xl border border-brand/30 bg-brand-soft p-4 shadow-[inset_4px_0_0_var(--color-brand)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-brand">Question {answered.length + 1}</p>
              {pending && (
                <span className="rounded-full border border-warn/30 bg-warn-bg px-2.5 py-0.5 text-[0.68rem] font-medium text-warn">
                  {REASON[pending.reason] ?? 'Needs a closer look'} · {fieldName(pending.field)}
                </span>
              )}
            </div>
            <p className="mt-2 text-[0.95rem] leading-relaxed text-ink">{open.text}</p>
            {open.explain && (
              <p className="mt-2.5 flex gap-2 rounded-lg bg-sunken px-3 py-2 text-[0.8rem] text-ink-soft">
                <CircleHelp aria-hidden size={14} className="mt-0.5 shrink-0 text-brand" />{open.explain}
              </p>
            )}
            {open.options && open.options.length > 0 && (
              <div className="mt-3">
                <p className="mb-1.5 font-mono text-[0.65rem] uppercase tracking-[0.08em] text-ink-faint">Quick replies</p>
                <ul className="flex flex-col gap-1.5">
                  {open.options.map((o) => (
                    <li key={o}>
                      <button type="button" onClick={() => send(o)}
                        className="w-full rounded-xl border border-line bg-sunken px-3.5 py-2 text-left text-sm text-ink transition-[border-color,background-color,transform] duration-200 hover:border-brand/30 hover:bg-brand-soft active:scale-[0.99]">
                        {o}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </article>
        )}

        {!open && !thinking && !stuck && answered.length === 0 && (
          <div className="mt-3 flex flex-col items-center rounded-xl border border-dashed border-line-strong px-4 py-6 text-center">
            <p className="font-display text-xl text-ink">Let’s sharpen your idea</p>
            <p className="mt-1 max-w-xs text-sm text-ink-soft">I will ask a few short questions so I can find the right papers.</p>
            <button type="button" onClick={() => send(b.project.originalIdea)} disabled={!b.project.originalIdea}
              className="btn-aurora mt-4 inline-flex h-10 items-center rounded-full px-5 text-sm font-semibold text-white disabled:opacity-40">
              Start with my idea
            </button>
          </div>
        )}

        {reviewing && !thinking && !stuck && (
          <p className="mt-3 rounded-xl border border-line px-3 py-3 text-sm text-ink-soft">
            No question is open. Check the profile on the right: fix anything the AI got wrong, then confirm it. You can still tell me more below.
          </p>
        )}
        <div ref={end} />
      </section>
    </div>

    {/* the answer box stays in view while the questions above scroll */}
      <form onSubmit={submit} className="rounded-xl border border-line bg-surface transition-[border-color,box-shadow] focus-within:border-brand focus-within:shadow-[0_0_0_4px_rgb(75_91_200/0.12)] mx-3 mb-3 shrink-0 lg:mx-5 lg:mb-5">
        <div className="rounded-xl bg-surface p-2.5">
          <label htmlFor="answer" className="sr-only">Your answer</label>
          <textarea id="answer" rows={3} value={draft} onChange={(e) => { setDraft(e.target.value); setSaved(false) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft) } }}
            placeholder={open ? 'Type your answer, or pick a quick reply above…' : 'Tell me more, or ask: find papers, show gaps…'}
            className="w-full resize-none bg-transparent px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-faint" />
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-0.5">
            <span role="status" className="text-xs text-ink-faint">{saved ? 'Draft saved on this device' : 'Enter to send · Shift+Enter for a new line'}</span>
            <span className="flex items-center gap-2">
              <button type="button" onClick={save} disabled={!draft.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line px-3.5 text-xs font-medium text-ink transition-colors hover:border-line-strong hover:text-ink disabled:opacity-35">
                <Save aria-hidden size={13} /> Save draft
              </button>
              <button type="submit" disabled={!draft.trim() || thinking || !!stuck}
                className="btn-aurora inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold text-white disabled:opacity-35">
                Send answer <Send aria-hidden size={13} />
              </button>
            </span>
          </div>
        </div>
      </form>
    </div>
  )
}
