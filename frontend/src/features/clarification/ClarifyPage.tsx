import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { Bot, Info, MessagesSquare, Send } from 'lucide-react'
import { useBundle, useProject } from '@/store/project'
import { FIELD_STATUS, PROVENANCE } from '@/lib/labels'
import { Badge, Button, Card, EmptyState, PageHeader } from '@/components/ui'

export function ClarifyPage() {
  const b = useBundle()
  const { sendMessage } = useProject()
  const [draft, setDraft] = useState('')
  const endRef = useRef<HTMLLIElement>(null)
  const last = b.messages[b.messages.length - 1]
  const missing = b.profile.filter((f) => f.status === 'missing' || f.status === 'tentative').length

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [b.messages.length])

  const send = (text: string) => {
    if (!text.trim()) return
    sendMessage(text.trim())
    setDraft('')
  }

  return (
    <div className="max-w-6xl">
      <PageHeader eyebrow="Step 2 · Clarify" title="Clarify the problem">
        The assistant asks one question at a time and never assumes an answer. “I don’t know yet” is always a valid reply.
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <section aria-labelledby="chat-h" className="flex flex-col">
          <h2 id="chat-h" className="sr-only">Conversation</h2>
          <Card className="flex flex-1 flex-col">
            {b.messages.length === 0 ? (
              <div className="p-6"><EmptyState icon={MessagesSquare} title="No conversation yet">Describe your idea below to start.</EmptyState></div>
            ) : (
              <ol className="max-h-[32rem] flex-1 space-y-4 overflow-y-auto p-4 sm:p-5" aria-live="polite">
                {b.messages.map((m) => (
                  <li key={m.id} className={clsx('flex gap-2.5', m.role === 'user' && 'flex-row-reverse')}>
                    {m.role === 'agent' && (
                      <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-src-ai-bg text-src-ai"><Bot size={15} /></span>
                    )}
                    <div className={clsx('max-w-[85%]', m.role === 'user' && 'text-right')}>
                      <p className="sr-only">{m.role === 'agent' ? 'Assistant:' : 'You:'}</p>
                      <p className={clsx('inline-block rounded-lg px-3.5 py-2 text-left text-[0.9375rem] leading-relaxed',
                        m.role === 'agent' ? 'bg-sunken' : 'bg-brand text-white')}>{m.text}</p>
                      {m.explain && (
                        <p className="mt-1 flex gap-1 text-xs text-ink-faint"><Info aria-hidden size={13} className="mt-px shrink-0" />{m.explain}</p>
                      )}
                      {m.options && m === last && (
                        <div role="group" aria-label="Suggested answers" className="mt-2 flex flex-wrap gap-2">
                          {m.options.map((o) => (
                            <button key={o} type="button" onClick={() => send(o)}
                              className={clsx('min-h-9 rounded-full border px-3 py-1 text-sm transition-colors duration-150',
                                o.startsWith('I don') ? 'border-dashed border-line-strong text-ink-soft hover:bg-sunken' : 'border-brand/40 text-brand hover:bg-brand-soft')}>
                              {o}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
                <li ref={endRef} aria-hidden />
              </ol>
            )}
            <form className="mt-auto flex items-end gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); send(draft) }}>
              <label className="flex-1">
                <span className="sr-only">Your answer</span>
                <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder="Type your answer…"
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft) } }}
                  className="block w-full resize-none rounded-md border border-line-strong px-3 py-2 text-sm" />
              </label>
              <Button type="submit" variant="primary" icon={Send} disabled={!draft.trim()}>Send</Button>
            </form>
          </Card>
          <p className="mt-2 text-xs text-ink-faint">Enter sends, Shift+Enter adds a line. Demo: the assistant does not reply yet.</p>
        </section>

        <section aria-labelledby="profile-h">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 id="profile-h">Problem profile</h2>
            {missing > 0 && <span className="text-xs text-warn">{missing} to confirm</span>}
          </div>
          <Card>
            {b.profile.length === 0 ? <p className="p-4 text-sm text-ink-soft">The profile fills in as you answer.</p> : (
              <dl className="divide-y divide-line">
                {b.profile.map((f) => (
                  <div key={f.key} className={clsx('px-4 py-3', f.status === 'missing' && 'bg-bad-bg/40')}>
                    <dt className="flex items-center justify-between gap-2 text-xs font-semibold text-ink-soft">
                      <span title={f.hint}>{f.label}</span>
                      <Badge tone={FIELD_STATUS[f.status].tone}>{FIELD_STATUS[f.status].label}</Badge>
                    </dt>
                    <dd className="mt-1 text-sm">
                      {f.value || <span className="italic text-ink-faint">Not provided — {f.hint.toLowerCase()}</span>}
                      {f.value && <span className="ml-1 text-xs text-ink-faint">· from {PROVENANCE[f.source]}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </Card>
        </section>
      </div>
    </div>
  )
}
