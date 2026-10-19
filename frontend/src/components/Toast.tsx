import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface Toast { id: number; message: string; action?: { label: string; run: () => void } }
type Notify = (message: string, action?: Toast['action']) => void

const Ctx = createContext<Notify>(() => {})
const TIMEOUT_MS = 6000

/** Non-blocking confirmations. Destructive-ish actions pass an Undo action instead of asking first. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const seq = useRef(0)
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), [])
  const notify = useCallback<Notify>((message, action) => {
    const id = ++seq.current
    setToasts((t) => [...t.slice(-2), { id, message, action }])
    setTimeout(() => dismiss(id), TIMEOUT_MS)
  }, [dismiss])

  return (
    <Ctx.Provider value={notify}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-lg bg-ink px-4 py-2.5 text-sm text-white shadow-pop [animation:toast-in_0.5s_var(--ease-spring)_both]">
            <span className="flex-1">{t.message}</span>
            {t.action && (
              <button type="button" className="rounded px-2 py-1 font-semibold text-peach hover:bg-white/10"
                onClick={() => { t.action!.run(); dismiss(t.id) }}>
                {t.action.label}
              </button>
            )}
            <button type="button" aria-label="Dismiss" className="-mr-1 rounded p-1 text-white/70 hover:bg-white/10 hover:text-white"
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
