// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../src/store/auth', () => ({ getToken: () => 'tok', getRefreshToken: () => 'r', saveTokens: vi.fn(), SESSION_EXPIRED_EVENT: 'seapp:session-expired' }))
import { softGet } from '../src/api/http'

afterEach(() => vi.unstubAllGlobals())

it('treats a 401 from a best-effort call as "nothing", without renewing the token or ending the session', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }))
  vi.stubGlobal('fetch', fetchMock)
  const expired = vi.fn()
  window.addEventListener('seapp:session-expired', expired)
  expect(await softGet('/auth/me')).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(expired).not.toHaveBeenCalled()
})

it('returns the data of a successful best-effort call and null on a network failure', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ok', data: { email: 'a@b.c' } }), { status: 200 })))
  expect(await softGet('/auth/me')).toEqual({ email: 'a@b.c' })
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')))
  expect(await softGet('/auth/me')).toBeNull()
})
