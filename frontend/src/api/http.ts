import { getRefreshToken, getToken, saveTokens, SESSION_EXPIRED_EVENT } from '@/store/auth'

/** Minimal client for the backend's `ApiResponse<T>` envelope. */
const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://localhost:8080/api'

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly fields: Record<string, string> = {}) {
    super(message)
  }
}

interface Envelope<T> { status: string; message: string; data: T; errorCode: string | null }

/** Keep the deadline active through body reading; AI mutations may take the backend's full 300-second budget. */
async function fetchEnvelope<T>(path: string, init: RequestInit, timeoutMs: number, binary = false) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${BASE}${path}`, { ...init, signal: controller.signal })
    if (binary && res.ok) return { res, blob: await res.blob(), json: null }
    const json = res.status === 204 ? null : await res.json().catch(error => {
      if (controller.signal.aborted) throw error
      return null
    }) as Envelope<T> | null
    return { res, json }
  } catch {
    if (controller.signal.aborted) throw new ApiError('The request took too long. The server may still be working on it; reload the project before sending it again.', 408)
    throw new ApiError('Could not reach the server. Please check your connection and the backend status.', 0)
  } finally { clearTimeout(timer) }
}

export async function authRequest<T>(path: string, body: object): Promise<T> {
  const { res, json } = await fetchEnvelope<T>(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, 30000)
  if (!res.ok || !json) {
    const fields = json && typeof json.data === 'object' && json.data ? (json.data as Record<string, string>) : {}
    throw new ApiError(Object.values(fields)[0] ?? json?.message ?? `The request did not succeed (${res.status})`, res.status, fields)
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
      const { res, json } = await fetchEnvelope<{ accessToken: string; refreshToken?: string | null }>('/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      }, 30000)
      if (!res.ok || !json?.data?.accessToken) {
        if (res.status === 401 || res.status === 403) return false
        throw new ApiError('Could not renew your sign-in session. Please try again later.', res.ok ? 502 : res.status)
      }
      saveTokens(json.data.accessToken, json.data.refreshToken)
      return true
    } finally { setTimeout(() => { refreshing = null }, 0) }
  })()
  return refreshing
}

/** Reads the single-line JSON data events emitted by the authenticated chat stream. */
export async function apiEventStream(
  path: string, body: object, receive: (event: unknown) => void, timeout = 90000, checkpoint = false,
) {
  const key = `seapp.workflow-run:${path}`
  let runId: string | undefined
  if (checkpoint) {
    try {
      const [saved, started] = (localStorage.getItem(key) ?? '').split(':')
      if (saved && Date.now() - Number(started) < 24 * 60 * 60 * 1000) runId = saved
      else {
        runId = crypto.randomUUID()
        localStorage.setItem(key, `${runId}:${Date.now()}`)
      }
    } catch { /* Workflows still run when browser storage is unavailable. */ }
  }
  let completed = false
  let failed = false
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const send = (token: string | null) => fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(runId ? { 'X-Workflow-Run': runId } : {}) },
    body: JSON.stringify(body),
    signal: controller.signal,
  })
  try {
    const token = getToken()
    let response = await send(token)
    if (response.status === 401 && token) {
      if (!await refreshSession(token)) window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
      else if (getToken() !== token) {
        await response.body?.cancel()
        response = await send(getToken())
      }
    }
    const contentType = response.headers.get('content-type')
    if (!response.ok && contentType?.startsWith('application/json')) {
      const error = await response.json().catch(() => null) as Envelope<unknown> | null
      throw new ApiError(error?.message || 'Could not load the live response.', response.status)
    }
    if (!response.ok || !response.body || !contentType?.startsWith('text/event-stream')) {
      throw new ApiError('Could not load the live response.', response.status)
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let pending = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        pending += value
        let newline: number
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline).trimEnd()
          pending = pending.slice(newline + 1)
          if (line.startsWith('data: ')) {
            const event = JSON.parse(line.slice(6))
            receive(event)
            if (event?.type === 'error') failed = true
            if (event?.type === 'result' && !event.paperId) completed = true
          }
        }
      }
    } finally { reader.releaseLock() }
  } finally {
    if (completed && !failed && runId) {
      try {
        if (localStorage.getItem(key)?.startsWith(`${runId}:`)) localStorage.removeItem(key)
      } catch { /* The result was received even if storage is unavailable. */ }
    }
    clearTimeout(timer)
    controller.abort()
  }
}

/** Authenticated call (Bearer JWT). Renews an expired token once and retries. Resolves to `data`; 204 resolves to undefined. */
export async function apiRequest<T>(method: string, path: string, body?: object, timeoutMs?: number): Promise<T> {
  return authenticatedRequest<T>(method, path, body, false, timeoutMs)
}

export function apiBlob(path: string): Promise<Blob> {
  return authenticatedRequest<Blob>('GET', path, undefined, true)
}

async function authenticatedRequest<T>(method: string, path: string, body?: object, binary = false, timeoutMs?: number): Promise<T> {
  const multipart = body instanceof FormData
  const send = (token: string | null) => fetchEnvelope<T>(path, {
    method,
    headers: { ...(body && !multipart ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: multipart ? body : body ? JSON.stringify(body) : undefined,
  }, timeoutMs ?? (multipart ? 105000 : method === 'GET' ? 30000 : 330000), binary)
  const used = getToken()
  let response = await send(used)
  if (response.res.status === 401 && used) {
    if (!await refreshSession(used)) {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
      throw new ApiError('Your session has expired. Please sign in again.', 401)
    }
    if (getToken() && getToken() !== used) response = await send(getToken())
  }
  const { res, json, blob } = response
  if (blob) return blob as T
  if (res.status === 204) return undefined as T
  if (!res.ok || !json) throw new ApiError(json?.message ?? `The request did not succeed (${res.status})`, res.status)
  return json.data
}
