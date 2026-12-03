import { useEffect, useId, useRef, type ReactNode } from 'react'
import clsx from 'clsx'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Moves focus back to `element` only if it is still in the page and can take focus; never throws. */
function restoreFocus(element: HTMLElement | null) {
  try {
    if (!element || !element.isConnected || element === document.body) return
    // Hidden inside a closed menu: focusing it would do nothing useful.
    if (element.closest('details:not([open]) > :not(summary)')) return
    element.focus?.()
  } catch { /* focus is best-effort */ }
}

/**
 * A small in-app confirmation, used instead of the browser's `window.confirm`. Controlled: render it while a
 * confirmation is pending and close it from `onCancel` / `onConfirm`. Escape and a click on the backdrop cancel
 * (both are ignored while `busy`); Tab stays inside the dialog; focus starts on Cancel (the safe choice) and returns
 * to where it was when the dialog closes, if that element is still there.
 */
export function ConfirmDialog({ title, children, confirmLabel, cancelLabel = 'Cancel', tone = 'danger', busy = false, onConfirm, onCancel }: {
  title: string
  children?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'danger' | 'default'
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const titleId = useId()
  const bodyId = useId()
  const cancel = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const busyRef = useRef(busy)
  busyRef.current = busy

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    cancel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!busyRef.current) onCancel()
        return
      }
      if (event.key !== 'Tab' || !dialog.current) return
      const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
      if (!items.length) { event.preventDefault(); dialog.current.focus(); return }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      const inside = dialog.current.contains(active)
      if (event.shiftKey && (!inside || active === first || active === dialog.current)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (!inside || active === last)) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); restoreFocus(previous) }
  }, [onCancel])

  // Disabling the focused button (e.g. while busy) would drop focus to the page; keep it inside the dialog.
  useEffect(() => {
    if (!busy || !dialog.current) return
    const active = document.activeElement
    if (!active || active === document.body || !dialog.current.contains(active) || (active as HTMLButtonElement).disabled) dialog.current.focus()
  }, [busy])

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel() }}>
      <div ref={dialog} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={children ? bodyId : undefined} aria-busy={busy || undefined}
        className="on-light w-full max-w-md rounded-2xl border border-line bg-surface p-5 text-ink shadow-pop outline-none">
        <h2 id={titleId} className="font-sans text-lg font-semibold tracking-normal text-ink">{title}</h2>
        {children && <div id={bodyId} className="mt-2 text-sm text-ink-soft">{children}</div>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={cancel} type="button" onClick={onCancel} disabled={busy}
            className="inline-flex h-10 items-center rounded-full border border-line-strong px-4 text-sm font-medium text-ink-soft hover:border-brand hover:text-brand disabled:opacity-50">
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} disabled={busy}
            className={clsx('inline-flex h-10 items-center rounded-full px-4 text-sm font-semibold text-white disabled:opacity-50',
              tone === 'danger' ? 'bg-bad hover:opacity-90' : 'bg-brand hover:opacity-90')}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
