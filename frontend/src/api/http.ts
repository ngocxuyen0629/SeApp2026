import { getRefreshToken, getToken, saveTokens, SESSION_EXPIRED_EVENT } from '@/store/auth'

/** Minimal client for the backend's `ApiResponse<T>` envelope. */
const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://localhost:8080/api'

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly fields: Record<string, string> = {}) {
    super(message)
  }
}

interface Envelope<T> { status: string; message: string; data: T; errorCode: string | null }

export async function authRequest<T>(path: string, body: object): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new ApiError('Cannot reach the server. Is the backend running?', 0)
  }
  const json = (await res.json().catch(() => null)) as Envelope<T> | null
  if (!res.ok || !json) {
    const fields = json && typeof json.data === 'object' && json.data ? (json.data as Record<string, string>) : {}
    throw new ApiError(Object.values(fields)[0] ?? json?.message ?? `Request failed (${res.status})`, res.status, fields)
  }
  return json.data
}

/**
 * A best-effort GET for things the app can live without (e.g. refreshing the shown name). Unlike `apiRequest` it never
 * renews the token and never reports an expired session: any failure, including a 401, just resolves to null.
 */
export async function softGet<T>(path: string): Promise<T | null> {
  const token = getToken()
  if (!token) return null
  try {
    const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) return null
    return ((await res.json().catch(() => null)) as Envelope<T> | null)?.data ?? null
  } catch { return null }
}

let refreshing: Promise<boolean> | null = null

/** Exchanges the refresh token for a new pair. One request at a time; resolves false when the session is over. */
function refreshSession(usedToken: string | null): Promise<boolean> {
  // Another call (or tab) already renewed the session while this request was in flight.
  if (getToken() !== usedToken && getToken()) return Promise.resolve(true)
  const refreshToken = getRefreshToken()
  if (!refreshToken) return Promise.resolve(false)
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      })
      const json = (await res.json().catch(() => null)) as Envelope<{ accessToken: string; refreshToken?: string | null }> | null
      if (!res.ok || !json?.data?.accessToken) {
        // Only a definite rejection ends the session; a network blip or server error should not log the user out.
        return res.status >= 500 ? true : false
      }
      saveTokens(json.data.accessToken, json.data.refreshToken)
      return true
    } catch { return true } finally { setTimeout(() => { refreshing = null }, 0) }
  })()
  return refreshing
}

/** Authenticated call (Bearer JWT). Renews an expired token once and retries. Resolves to `data`; 204 resolves to undefined. */
export async function apiRequest<T>(method: string, path: string, body?: object): Promise<T> {
  const send = async (token: string | null) => {
    try {
      return await fetch(`${BASE}${path}`, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw new ApiError('Cannot reach the server. Is the backend running?', 0)
    }
  }
  const used = getToken()
  let res = await send(used)
  if (res.status === 401 && used) {
    if (await refreshSession(used) && getToken() && getToken() !== used) res = await send(getToken())
    if (res.status === 401) {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
      throw new ApiError('Your session has expired. Please sign in again.', 401)
    }
  }
  if (res.status === 204) return undefined as T
  const json = (await res.json().catch(() => null)) as Envelope<T> | null
  if (!res.ok || !json) throw new ApiError(json?.message ?? `Request failed (${res.status})`, res.status)
  return json.data
}
