import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { NavLink, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { EllipsisVertical, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { deleteProject, describeError, renameProject } from '@/api/client'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { PROJECT_RENAMED_EVENT } from '@/store/project'
import { JOURNEY, progressOf, stageLabel, stepNumber } from '@/lib/progress'
import type { ProjectSummary, StageStatus } from '@/types'

const MENU_WIDTH = 192

/** "Step 3 of 6 · Compare papers", or "All 6 steps done". */
function progressText(project: ProjectSummary): string {
  const { done, total, current, finished } = progressOf(project)
  if (finished) return `All ${total} steps done`
  if (!current) return `${done} of ${total} steps done`
  return `Step ${stepNumber(current.id)} of ${total} · ${stageLabel(current.id)}`
}

/** Point on a circle of radius r around (8, 8), at `deg` degrees clockwise from the top. */
function point(r: number, deg: number) {
  const rad = ((deg - 90) * Math.PI) / 180
  return `${(8 + r * Math.cos(rad)).toFixed(2)} ${(8 + r * Math.sin(rad)).toFixed(2)}`
}

/**
 * Six arcs, one per journey step, clockwise from the top: done steps solid, the current one half strength, the rest
 * faint. Drawn in currentColor so it follows the row (white, or brand on the open project).
 */
function ProgressRing({ project }: { project: ProjectSummary }) {
  const { current } = progressOf(project)
  const statuses: StageStatus[] = JOURNEY.map((id) => project.stages.find((s) => s.id === id)?.status ?? 'not_started')
  const r = 6
  return (
    <svg aria-hidden viewBox="0 0 16 16" width={16} height={16} className="shrink-0" fill="none" stroke="currentColor" strokeWidth={2.5}>
      {statuses.map((status, i) => {
        const start = i * 60 + 6
        const end = (i + 1) * 60 - 6
        const isCurrent = current?.id === JOURNEY[i]
        return <path key={i} d={`M ${point(r, start)} A ${r} ${r} 0 0 1 ${point(r, end)}`}
          opacity={status === 'completed' ? 1 : isCurrent ? 0.55 : 0.22} />
      })}
    </svg>
  )
}

/**
 * One project in the sidebar list. A vertical ⋮ button (shown on hover or keyboard focus, always on touch screens)
 * opens a menu to pin, rename or delete the project. Rename edits the title in place; delete asks first.
 */
export function SidebarProjectItem({ project, active, pinned, onTogglePin, onChanged, onDeleted }: {
  project: ProjectSummary
  /** This project is the one open in the main area. */
  active: boolean
  pinned: boolean
  onTogglePin: () => void
  /** Reload the project list (after a rename or delete). */
  onChanged: () => void
  onDeleted: () => void
}) {
  const { id, title } = project
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(title)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  busyRef.current = busy
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // Enter and blur both save: only an open, idle rename may send, so a finished or cancelled one is never sent again.
  const renameOpen = useRef(false)
  const savingRename = useRef(false)

  const closeMenu = useCallback((refocus: boolean) => {
    setMenuOpen(false)
    if (refocus) trigger.current?.focus()
  }, [])

  // Place the menu next to the button, outside the sidebar's scroll box, flipping above when there is no room below.
  useLayoutEffect(() => {
    if (!menuOpen || !trigger.current) return
    const rect = trigger.current.getBoundingClientRect()
    const height = menu.current?.offsetHeight ?? 0
    const below = rect.bottom + 4
    const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - 4 - height) : below
    const left = Math.min(Math.max(8, rect.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8)
    setPosition({ top, left })
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const outside = (e: PointerEvent) => {
      const target = e.target as Node
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) closeMenu(false)
    }
    const away = (e: Event) => { if (!menu.current?.contains(e.target as Node)) closeMenu(false) }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', away)
    window.addEventListener('scroll', away, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', away)
      window.removeEventListener('scroll', away, true)
    }
  }, [menuOpen, closeMenu])

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true) }
    else if (e.key === 'Tab') closeMenu(false)
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1]?.focus() }
  }

  const startRename = () => {
    closeMenu(false)
    setDraft(title)
    setRenameError(null)
    renameOpen.current = true
    setRenaming(true)
  }
  const cancelRename = () => {
    renameOpen.current = false
    setRenaming(false)
    setRenameError(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  const saveRename = async () => {
    if (!renameOpen.current || savingRename.current) return
    const next = draft.trim()
    if (!next || next === title) { cancelRename(); return }
    savingRename.current = true
    setBusy(true)
    setRenameError(null)
    try {
      await renameProject(id, next)
      renameOpen.current = false
      setRenaming(false)
      onChanged()
      window.dispatchEvent(new CustomEvent(PROJECT_RENAMED_EVENT, { detail: id }))
    } catch (e) {
      setRenameError(describeError(e))
    } finally {
      savingRename.current = false
      setBusy(false)
    }
  }

  const askToDelete = () => {
    closeMenu(false)
    setDeleteError(null)
    setConfirmingDelete(true)
  }
  const cancelDelete = useCallback(() => {
    if (busyRef.current) return
    setConfirmingDelete(false)
    setDeleteError(null)
    trigger.current?.focus()
  }, [])
  const remove = async () => {
    if (busy) return
    setBusy(true)
    setDeleteError(null)
    try {
      await deleteProject(id)
      setConfirmingDelete(false)
      onDeleted()
      if (active) navigate('/projects')
      onChanged()
    } catch (e) { setDeleteError(describeError(e)) } finally { setBusy(false) }
  }

  const item = 'flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm outline-none'

  return (
    <li className="group/row relative">
      {renaming ? (
        <form onSubmit={(e) => { e.preventDefault(); void saveRename() }} className="px-1 py-0.5">
          <label htmlFor={`rename-${id}`} className="sr-only">Project title</label>
          <input id={`rename-${id}`} value={draft} maxLength={255} autoFocus disabled={busy}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void saveRename()}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); cancelRename() } }}
            className="h-10 w-full min-w-0 rounded-xl border border-white bg-white px-3 text-sm text-ink outline-none disabled:opacity-70" />
          {renameError && <p role="alert" className="px-2 pt-1 text-xs text-white">{renameError}</p>}
        </form>
      ) : (
        <NavLink to={`/projects/${id}`} title={`${title}
${progressText(project)}`} aria-label={pinned ? `${title}, pinned` : title}
          aria-describedby={`progress-${id}`}
          className={clsx(
            'project-row-link relative flex items-center gap-2.5 rounded-xl py-2 pl-3 pr-10 text-sm no-underline transition-[background-color,color] duration-200',
            active ? 'bg-white font-semibold text-brand shadow-sm' : 'text-white/90 hover:bg-white/15 hover:text-white')}>
          <ProgressRing project={project} />
          <span id={`progress-${id}`} className="sr-only">{progressText(project)}</span>
          <span className="sidebar-label min-w-0 flex-1 truncate">{title}</span>
        </NavLink>
      )}
      {!renaming && (
        <button ref={trigger} type="button" aria-label={`More actions for ${title}`} title="More actions"
          aria-haspopup="menu" aria-expanded={menuOpen} data-active={active || undefined}
          onClick={() => setMenuOpen((open) => !open)}
          className={clsx(
            'project-row-menu absolute right-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-lg transition-opacity',
            'opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100',
            menuOpen && 'opacity-100',
            active ? 'text-brand hover:bg-brand-soft' : 'text-white hover:bg-white/20')}>
          <EllipsisVertical aria-hidden size={16} />
        </button>
      )}
      {menuOpen && createPortal(
        <div ref={menu} role="menu" aria-label={`Actions for ${title}`} onKeyDown={onMenuKey}
          style={{ top: position?.top ?? -9999, left: position?.left ?? -9999, width: MENU_WIDTH }}
          className="on-light fixed z-[60] rounded-xl border border-line bg-surface p-1.5 text-ink shadow-pop">
          <button type="button" role="menuitem" onClick={() => { onTogglePin(); closeMenu(true) }}
            className={clsx(item, 'text-ink hover:bg-sunken focus:bg-sunken')}>
            {pinned ? <PinOff aria-hidden size={14} /> : <Pin aria-hidden size={14} />} {pinned ? 'Unpin' : 'Pin'}
          </button>
          <button type="button" role="menuitem" onClick={startRename}
            className={clsx(item, 'text-ink hover:bg-sunken focus:bg-sunken')}>
            <Pencil aria-hidden size={14} /> Rename
          </button>
          <button type="button" role="menuitem" onClick={askToDelete}
            className={clsx(item, 'text-bad hover:bg-bad-bg focus:bg-bad-bg')}>
            <Trash2 aria-hidden size={14} /> Delete
          </button>
        </div>, document.body)}
      {confirmingDelete && <ConfirmDialog title={`Delete “${title}”?`} confirmLabel={busy ? 'Deleting…' : 'Delete project'} tone="danger" busy={busy}
        onConfirm={() => void remove()} onCancel={cancelDelete}>
        <p>Its papers, gaps and history will be removed too. This cannot be undone.</p>
        {deleteError && <p role="alert" className="mt-2 text-bad">{deleteError}</p>}
      </ConfirmDialog>}
    </li>
  )
}
