import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent } from 'react'
import { ClipboardList, FileText, History, Lightbulb, Search, Table2 } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { CHAT_COMMANDS, parseChatCommand } from '@/lib/chatCommands'

const ICONS = { papers: FileText, matrix: Table2, gaps: Search, directions: Lightbulb, activity: History, profile: ClipboardList }

/** Picking a research command fills the draft; only Send/Enter starts the operation. */
export function useSlashCommands({ value, onChange, onOpen, disabled }: {
  value: string; onChange: (value: string) => void; onOpen?: (tab: ResultsTab) => void; disabled?: boolean
}) {
  const id = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [selected, setSelected] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const slash = value.trimStart().startsWith('/')
  const query = value.trimStart().slice(1).toLowerCase()
  const matches = CHAT_COMMANDS.filter((c) => `${c.command} ${c.label} ${c.hint}`.toLowerCase().includes(query))
  const active = Math.min(selected, matches.length - 1)
  const open = !!onOpen && slash && !/\s/.test(query) && !dismissed && !disabled
  useLayoutEffect(() => {
    if (!open) return
    const resize = () => {
      const chat = input.current?.closest('section[aria-label="Chat"]')
      const form = input.current?.form
      const header = list.current?.previousElementSibling
      if (chat && form && list.current && header) {
        const room = form.getBoundingClientRect().top - chat.getBoundingClientRect().top - header.getBoundingClientRect().height - 12
        list.current.style.maxHeight = `${Math.max(44, Math.min(288, window.innerHeight * 0.4, room))}px`
      }
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [open])
  useEffect(() => {
    const option = list.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!option || !list.current) return
    const bounds = list.current.getBoundingClientRect()
    const item = option.getBoundingClientRect()
    if (item.top < bounds.top) list.current.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) list.current.scrollTop += item.bottom - bounds.bottom
  }, [active, open])
  const choose = (command: typeof CHAT_COMMANDS[number]) => {
    if (disabled || !onOpen) return
    onChange(command.request ? `/${command.command} ` : '')
    setDismissed(true)
    if (!command.request) onOpen(command.tab)
    input.current?.focus({ preventScroll: true })
  }
  const submit = () => {
    if (!onOpen || !slash) return false
    const command = parseChatCommand(value)
    if (command?.request) return !!disabled
    if (command) choose(command)
    else if (open && matches[active]) choose(matches[active])
    return true
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.nativeEvent.isComposing) return false
    if (event.key === 'Escape') setDismissed(true)
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (matches.length) setSelected((active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
    } else if (event.key === 'Enter' && !event.shiftKey) {
      if (matches[active]) choose(matches[active])
    }
    else return false
    event.preventDefault()
    return true
  }

  return {
    submit, onKeyDown,
    inputProps: {
      ref: input,
      'aria-autocomplete': 'list' as const,
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': open && active >= 0 ? `${id}-${active}` : undefined,
      onFocus: () => setDismissed(false),
      onBlur: (event: FocusEvent<HTMLTextAreaElement>) => {
        const next = event.relatedTarget
        if (!(next instanceof HTMLButtonElement && next.type === 'submit' && next.form === event.currentTarget.form)) setDismissed(true)
      },
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => { onChange(event.target.value); setSelected(0); setDismissed(false) },
    },
    menu: open && <div className="absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-xl border border-line bg-surface shadow-pop">
      <p className="border-b border-line px-3 py-2 text-xs text-ink-faint">↑↓ chọn · Enter điền lệnh · Thêm yêu cầu phía sau rồi gửi</p>
      <ul ref={list} id={id} role="listbox" aria-label="Chat commands" className="max-h-[min(18rem,40dvh)] overflow-y-auto p-1">
        {matches.map((c, i) => { const Icon = ICONS[c.tab]; return <li key={c.command} role="presentation">
          <button id={`${id}-${i}`} type="button" role="option" aria-selected={i === active} tabIndex={-1}
            onPointerDown={(e) => e.preventDefault()} onClick={() => choose(c)}
            className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${i === active ? 'bg-brand-soft text-brand' : 'text-ink-soft hover:bg-sunken'}`}>
            <Icon aria-hidden size={17} className="shrink-0" /><span className="min-w-0"><span className="block text-sm font-medium">/{c.command} · {c.label}</span><span className="block text-xs text-ink-faint">{c.hint}</span></span>
          </button>
        </li>})}
        {matches.length === 0 && <li role="presentation" className="px-3 py-4 text-sm text-ink-soft">Không có lệnh phù hợp. Gõ / để xem tất cả.</li>}
      </ul>
    </div>,
  }
}
