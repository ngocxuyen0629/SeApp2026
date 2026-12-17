import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { Info, X } from 'lucide-react'

interface Toast { id: number; message: string; description?: string; action?: { label: string; run: () => void } }
type Notify = (message: string, action?: Toast['action'], description?: string) => void

const Ctx = createContext<Notify>(() => {})
const TIMEOUT_MS = 6000

/** Non-blocking confirmations. Destructive-ish actions pass an Undo action instead of asking first. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const seq = useRef(0)
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), [])
  const notify = useCallback<Notify>((message, action, description) => {
    const id = ++seq.current
    setToasts((t) => [...t.slice(-2), { id, message, description, action }])
    setTimeout(() => dismiss(id), TIMEOUT_MS)
  }, [dismiss])

  return (
    <Ctx.Provider value={notify}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-3 z-[60] flex flex-col gap-2 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:w-[22rem]">
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto flex w-full items-start gap-3 rounded-xl border border-line bg-surface p-3 text-ink shadow-pop motion-safe:[animation:toast-in_0.25s_var(--ease-spring)_both]">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
              <Info aria-hidden size={16} />
            </span>
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <p className="text-sm font-semibold">{t.message}</p>
              {t.description && <p className="mt-0.5 text-xs leading-relaxed text-ink-soft">{t.description}</p>}
            </div>
            {t.action && (
              <button type="button" className="rounded px-2 py-1 text-sm font-semibold text-brand hover:bg-brand-soft"
                onClick={() => { t.action!.run(); dismiss(t.id) }}>
                {t.action.label}
              </button>
            )}
            <button type="button" aria-label="Dismiss notification"
              className="grid size-8 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-sunken hover:text-ink focus-visible:outline-2 focus-visible:outline-brand"
              onClick={() => dismiss(t.id)}>
              <X aria-hidden size={16} />
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}

export const useToast = () => useContext(Ctx)

export function useFallbackToast() {
  const notify = useToast()
  return useCallback(() => notify(
    'Switching to the fallback model', undefined, 'The primary model is unavailable. Your request is still running.',
  ), [notify])
}
