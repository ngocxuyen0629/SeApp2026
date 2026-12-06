/**
 * Auth against the backend (`/api/auth/*`). The session is the JWT plus the user's name and
 * email, kept in localStorage. `signIn` / `register` resolve to an error message (or null on
 * success) so forms can show it; they never throw.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { authRequest, softGet, ApiError } from '@/api/http'
import { DEMO_USER, demoEnabled, setDemo } from '@/api/demo'

export interface User { name: string; email: string }

interface Session extends User { token: string; refreshToken?: string }

interface AuthPayload { accessToken: string; refreshToken?: string | null; user: { email: string; displayName: string | null } }

const KEY = 'seapp.session'

function read(): Session | null {
  try {
    const raw = localStorage.getItem(KEY)
    const v = raw && JSON.parse(raw)
    return v && typeof v.token === 'string' && typeof v.email === 'string' && typeof v.name === 'string'
      ? { token: v.token, email: v.email, name: v.name, refreshToken: typeof v.refreshToken === 'string' ? v.refreshToken : undefined } : null
  } catch { return null }
}

export function write(session: Session | null) {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session))
    else localStorage.removeItem(KEY)
  } catch { /* storage blocked: the session then lasts until the page reloads */ }
}

/** Current JWT for API calls, or null when signed out. */
export const getToken = (): string | null => read()?.token ?? null
export const getRefreshToken = (): string | null => read()?.refreshToken ?? null

/** Replaces the stored tokens after a refresh, keeping the user's name and email. */
export function saveTokens(accessToken: string, refreshToken?: string | null) {
  const cur = read()
  if (!cur) return
  write({ ...cur, token: accessToken, refreshToken: refreshToken ?? cur.refreshToken })
  window.dispatchEvent(new Event(TOKENS_EVENT))
}

/** Fired when the session can no longer be renewed, so the UI sends the user back to sign in. */
export const SESSION_EXPIRED_EVENT = 'seapp:session-expired'
const TOKENS_EVENT = 'seapp:tokens'

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const MIN_PASSWORD = 6

interface AuthApi {
  user: User | null
  /** True when `user` is only the sample-mode user, not a real account. */
  isSample: boolean
  signIn: (email: string, password: string) => Promise<string | null>
  register: (name: string, email: string, password: string) => Promise<string | null>
  signOut: () => void
  /** Turns on sample mode now, so the sample user counts as signed in without a reload. */
  enterSample: () => void
}

const Ctx = createContext<AuthApi | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(read)
  const [sample, setSample] = useState(demoEnabled)

  // Signing out in one tab signs out the others.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === KEY || e.key === null) setSession(read()) }
    const onExpired = () => { write(null); setSession(null) }
    window.addEventListener('storage', onStorage)
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired) }
  }, [])

  const start = useCallback(async (path: string, body: object): Promise<string | null> => {
    try {
      const res = await authRequest<AuthPayload>(path, body)
      const next = { token: res.accessToken, refreshToken: res.refreshToken ?? undefined, email: res.user.email, name: res.user.displayName ?? res.user.email }
      write(next)
      setSession(next)
      // A real account replaces sample mode, so its own data is shown from now on.
      setDemo(false); setSample(false)
      return null
    } catch (e) {
      return e instanceof ApiError ? e.message : 'Something went wrong. Please try again.'
    }
  }, [])

  const signIn = useCallback<AuthApi['signIn']>(
    (email, password) => start('/auth/login', { email: email.trim(), password }), [start])
  const register = useCallback<AuthApi['register']>(
    (name, email, password) => start('/auth/register', { displayName: name.trim(), email: email.trim(), password }), [start])
  const signOut = useCallback(() => {
    // End the session on the server too, so the refresh token stops working. Signing out locally never waits for it.
    const refreshToken = session?.refreshToken
    if (refreshToken) void authRequest('/auth/logout', { refreshToken }).catch(() => undefined)
    write(null); setDemo(false); setSample(false); setSession(null)
  }, [session])

  const enterSample = useCallback(() => { setDemo(true); setSample(true) }, [])

  // Keep the shown name and email in step with the account (it may have changed since sign-in).
  const signedIn = !!session?.token
  useEffect(() => {
    if (!signedIn) return
    let live = true
    softGet<{ email: string; displayName: string | null }>('/auth/me').then((me) => {
      if (!live || !me?.email) return
      const cur = read()
      if (!cur) return
      const next = { ...cur, email: me.email, name: me.displayName ?? me.email }
      if (next.email === cur.email && next.name === cur.name) return
      write(next)
      setSession(next)
    })
    return () => { live = false }
  }, [signedIn])

  // Sample mode has no backend to sign in to, so it brings its own user
  const user = useMemo<User | null>(() => (session ? { name: session.name, email: session.email } : sample ? DEMO_USER : null), [session, sample])
  const isSample = !session && sample
  const api = useMemo(() => ({ user, isSample, signIn, register, signOut, enterSample }), [user, isSample, signIn, register, signOut, enterSample])
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useAuth(): AuthApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>')
  return v
}
