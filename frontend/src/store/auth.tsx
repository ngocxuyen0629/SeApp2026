/**
 * Auth against the backend (`/api/auth/*`). The session is the JWT plus the user's name and
 * email, kept in localStorage. `signIn` / `register` resolve to an error message (or null on
 * success) so forms can show it; they never throw.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { authRequest, ApiError } from '@/api/http'
import { DEMO_USER, demoEnabled, setDemo } from '@/api/demo'

export interface User { name: string; email: string }

interface Session extends User { token: string }

interface AuthPayload { accessToken: string; user: { email: string; displayName: string | null } }

const KEY = 'seapp.session'

function read(): Session | null {
  try {
    const raw = localStorage.getItem(KEY)
    const v = raw && JSON.parse(raw)
    return v && typeof v.token === 'string' && typeof v.email === 'string' && typeof v.name === 'string'
      ? { token: v.token, email: v.email, name: v.name } : null
  } catch { return null }
}

function write(session: Session | null) {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session))
    else localStorage.removeItem(KEY)
  } catch { /* storage blocked: the session then lasts until the page reloads */ }
}

/** Current JWT for API calls, or null when signed out. */
export const getToken = (): string | null => read()?.token ?? null

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const MIN_PASSWORD = 6

interface AuthApi {
  user: User | null
  signIn: (email: string, password: string) => Promise<string | null>
  register: (name: string, email: string, password: string) => Promise<string | null>
  signOut: () => void
}

const Ctx = createContext<AuthApi | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(read)
  const [sample, setSample] = useState(demoEnabled)

  // Signing out in one tab signs out the others.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === KEY || e.key === null) setSession(read()) }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const start = useCallback(async (path: string, body: object): Promise<string | null> => {
    try {
      const res = await authRequest<AuthPayload>(path, body)
      const next = { token: res.accessToken, email: res.user.email, name: res.user.displayName ?? res.user.email }
      write(next)
      setSession(next)
      return null
    } catch (e) {
      return e instanceof ApiError ? e.message : 'Something went wrong. Please try again.'
    }
  }, [])

  const signIn = useCallback<AuthApi['signIn']>(
    (email, password) => start('/auth/login', { email: email.trim(), password }), [start])
  const register = useCallback<AuthApi['register']>(
    (name, email, password) => start('/auth/register', { displayName: name.trim(), email: email.trim(), password }), [start])
  const signOut = useCallback(() => { write(null); setDemo(false); setSample(false); setSession(null) }, [])

  // Sample mode has no backend to sign in to, so it brings its own user
  const user = useMemo<User | null>(() => (session ? { name: session.name, email: session.email } : sample ? DEMO_USER : null), [session, sample])
  const api = useMemo(() => ({ user, signIn, register, signOut }), [user, signIn, register, signOut])
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useAuth(): AuthApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>')
  return v
}
