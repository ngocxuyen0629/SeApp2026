/**
 * DEMO AUTH — no server involved. The backend has JWT config but no login endpoint yet,
 * so a session is just a name + email in localStorage. Replace `signIn` / `signOut` with
 * real API calls (and keep the `useAuth` shape) when the endpoint exists.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export interface User { name: string; email: string }

const KEY = 'seapp.demo-session'
const LATENCY_MS = 600

function read(): User | null {
  try {
    const raw = localStorage.getItem(KEY)
    const v = raw && JSON.parse(raw)
    return v && typeof v.email === 'string' && typeof v.name === 'string' ? { name: v.name, email: v.email } : null
  } catch { return null }
}

function write(user: User | null) {
  try {
    if (user) localStorage.setItem(KEY, JSON.stringify(user))
    else localStorage.removeItem(KEY)
  } catch { /* storage blocked: the session then lasts until the page reloads */ }
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const MIN_PASSWORD = 6

export function nameFromEmail(email: string): string {
  const local = email.split('@')[0].replace(/[._-]+/g, ' ').trim()
  return local ? local.replace(/\b\w/g, (c) => c.toUpperCase()) : 'Researcher'
}

interface AuthApi {
  user: User | null
  signIn: (email: string, password: string) => Promise<void>
  signOut: () => void
}

const Ctx = createContext<AuthApi | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(read)

  // Signing out in one tab signs out the others.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === KEY || e.key === null) setUser(read()) }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const signIn = useCallback<AuthApi['signIn']>(async (email) => {
    await new Promise((r) => setTimeout(r, LATENCY_MS))
    const next = { email: email.trim(), name: nameFromEmail(email) }
    write(next)
    setUser(next)
  }, [])

  const signOut = useCallback(() => { write(null); setUser(null) }, [])

  const api = useMemo(() => ({ user, signIn, signOut }), [user, signIn, signOut])
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useAuth(): AuthApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>')
  return v
}
