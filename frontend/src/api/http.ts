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
