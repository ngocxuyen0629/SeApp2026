// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toChatMessage, replyFromView, type ClarificationView } from '../src/api/mappers'
import { ApiError, apiBlob, apiEventStream, apiRequest } from '../src/api/http'
import { describeError } from '../src/api/client'
import { ChatPanel } from '../src/features/workspace/ChatPanel'
const store = vi.hoisted(() => ({
  bundle: null as any,
  thinking: false,
  liveReply: undefined as { scope?: 'clarification'; status: string; steps: string[]; text: string } | undefined,
}))
vi.mock('../src/store/project', () => ({ useProject: () => store }))
afterEach(async () => { if (vi.isFakeTimers()) await vi.runOnlyPendingTimersAsync(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear() })
const question = 'Bạn muốn đo **trí nhớ** thế nào?\n\n1. Nhớ sai\n2. Bỏ sót\n\n$F_1$'
const explanation = 'Cần làm rõ **cách đo**.'
const full = `${explanation}\n${question}`
const structured = { kind: 'QUESTION', question, explanation, options: ['Nhớ sai', 'Bỏ sót'] }

it('shows the active M2 step and lets the user open previous lookup steps until the saved reply arrives', () => {
  const read = 'Đang đọc yêu cầu và kiểm tra hồ sơ…'
  const lookup = 'Đang tra cứu thuật ngữ công khai…'
  const review = 'Đang phân tích kết quả tra cứu…'
  const steps = [read, lookup, review, lookup]
  store.bundle = { project: { id: 'm2', originalIdea: 'HFE' }, messages: [] }
  store.thinking = true
  store.liveReply = { scope: 'clarification', status: read, steps: [read], text: '' }
  try {
    const { rerender } = render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent(read)
    expect(screen.queryByText(lookup)).not.toBeInTheDocument()
    store.liveReply = { scope: 'clarification', status: lookup, steps, text: '' }
    rerender(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent(lookup)
    const previous = screen.getByText('Previous steps')
    expect(previous.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(previous)
    expect(screen.getByText(review)).toBeVisible()
    expect(screen.getAllByText(lookup)).toHaveLength(2)
    store.thinking = false
    store.liveReply = undefined
    store.bundle.messages = [{ id: 'saved', role: 'agent', text: question }]
    rerender(<ChatPanel onSend={vi.fn()} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByText('trí nhớ')).toBeVisible()
  } finally {
    store.thinking = false
    store.liveReply = undefined
  }
})

it('renders explanations before open and historical questions, with Markdown and math', () => {
  store.bundle = { project: { id: 'diagnosis', originalIdea: 'Sleep and memory' }, messages: [
    { id: 'u', role: 'user', text: 'Vì sao cần làm rõ vấn đề nghiên cứu?' },
    { id: 'a1', role: 'agent', text: question, explain: explanation }, { id: 'u1', role: 'user', text: 'Nhớ sai' },
    { id: 'a2', role: 'agent', text: question, explain: explanation },
  ] }
  const { container } = render(<ChatPanel onSend={() => {}} />)
  const turns = container.querySelectorAll('.agent-turn')
  const card = turns[3]
  expect(card.querySelector('ol')?.children).toHaveLength(2)
  expect(card.querySelector('.katex')).not.toBeNull()
  for (const turn of [turns[1], card]) {
    expect(Array.from(turn.querySelectorAll('.agent-markdown strong'), (node) => node.textContent)).toEqual(['cách đo', 'trí nhớ'])
    expect(turn.querySelector('details')).toBeNull()
  }
  expect(screen.queryByText('Giải thích thêm')).not.toBeInTheDocument()
})

it('keeps the stored question text on live replies and reload without repeating explanation', () => {
  const live = replyFromView({ displayText: full, reply: structured } as ClarificationView, 'a')
  const saved = toChatMessage({ id: 'a', sequence: 1, role: 'ASSISTANT', text: full, reply: structured, timestamp: '' })
  for (const result of [live, saved]) {
    expect(result.text).toBe(full)
    expect(result.explain).toBeUndefined()
  }
})

it('renders the cited phrase as a link alongside LaTeX in live and reloaded M2 replies', () => {
  const text = 'Bạn muốn đo $F_1$ trên [Humanity’s First Exam](<https://example.test/hfe>) thế nào?'
  const live = replyFromView({ displayText: text } as ClarificationView, 'a')
  const saved = toChatMessage({ id: 'a', sequence: 1, role: 'ASSISTANT', text, timestamp: '' })
  store.bundle = { project: { id: 'm2', originalIdea: 'HFE' }, messages: [live] }
  const { container, rerender } = render(<ChatPanel onSend={vi.fn()} />)
  function expectLinkedQuestion() {
    expect(screen.getByRole('link', { name: 'Humanity’s First Exam' })).toHaveAttribute('href', 'https://example.test/hfe')
    expect(container.querySelector('.katex')).toBeVisible()
  }
  expectLinkedQuestion()
  store.bundle.messages = [saved]
  rerender(<ChatPanel onSend={vi.fn()} />)
  expectLinkedQuestion()
})

it('keeps review text and does not duplicate an explanation already inside it', () => {
  const result = replyFromView({ displayText: full, reply: { ...structured, kind: 'REVIEW', question: null } } as ClarificationView, 'a')
  expect(result.text).toBe(full)
  expect(result.explain).toBeUndefined()
})

it('offers the unknown option even when it was only included in the display text', () => {
  const unknown = 'Chưa biết — hãy gợi ý thêm theo hồ sơ hiện có'
  const result = replyFromView({ displayText: `${full}\n3. ${unknown}`, reply: { ...structured, kind: 'REVIEW' } } as ClarificationView, 'a')
  expect(result.options).toContain(unknown)
})

it('explains why gap search stopped and keeps network errors distinct', () => {
  expect(describeError(new ApiError('Could not generate research gaps (GAP_AI_INVALID_OUTPUT)', 502)))
    .toBe('Gap search stopped because the AI response did not pass validation. No new gaps were saved. (GAP_AI_INVALID_OUTPUT)')
  expect(describeError(new ApiError('Could not generate research gaps (GAP_AI_TIMEOUT)', 504)))
    .toBe('Gap search reached its time limit. No new gaps were saved. (GAP_AI_TIMEOUT)')
  expect(describeError(new ApiError('Gap verification returned invalid structured output; retry is available', 502)))
    .toBe('Gap verification stopped because the AI response did not pass validation. No new report was saved.')
  expect(describeError(new ApiError('network unavailable', 0))).toContain('Could not reach the server')
})

function hangUntilAborted(_url: unknown, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
}

it('releases a stalled read after 30 seconds with an explicit timeout, not a network error', async () => {
  vi.useFakeTimers(); vi.stubGlobal('fetch', vi.fn(hangUntilAborted))
  const result = apiRequest('GET', '/projects').catch(e => e)
  await vi.advanceTimersByTimeAsync(30000)
  const error = await Promise.race([result, Promise.resolve(null)])
  expect(error).toBeInstanceOf(ApiError)
  expect(error.status).toBe(408)
})

it('allows long AI work but never automatically replays a timed-out mutation', async () => {
  vi.useFakeTimers(); const fetchMock = vi.fn(hangUntilAborted); vi.stubGlobal('fetch', fetchMock)
  let finished = false
  const result = apiRequest('POST', '/projects/p/gaps/generate', {}).catch(e => { finished = true; return e })
  await vi.advanceTimersByTimeAsync(300000)
  expect(finished).toBe(false)
  await vi.advanceTimersByTimeAsync(30000)
  const error = await Promise.race([result, Promise.resolve(null)])
  expect(error?.status).toBe(408)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('passes multipart content through to the browser and times out PDF inspection after 105 seconds', async () => {
  vi.useFakeTimers()
  const fetchMock = vi.fn(hangUntilAborted)
  vi.stubGlobal('fetch', fetchMock)
  const form = new FormData()
  form.set('file', new File(['%PDF-test'], 'math.pdf'))
  const result = apiRequest('POST', '/projects/p/papers/pdf/inspect', form).catch(e => e)
  const init = fetchMock.mock.calls[0][1]
  expect(init?.body).toBe(form)
  expect(new Headers(init?.headers).has('Content-Type')).toBe(false)
  await vi.advanceTimersByTimeAsync(104999)
  expect(init?.signal?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect((await result).status).toBe(408)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('refreshes the session before fetching the authenticated PDF as binary', async () => {
  vi.useFakeTimers()
  localStorage.setItem('seapp.session', JSON.stringify({ token: 'old', refreshToken: 'refresh', email: 'test@example.test', name: 'Test' }))
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/auth/refresh')) return Response.json({ data: { accessToken: 'new', refreshToken: 'next' } })
    if (new Headers(init.headers).get('Authorization') === 'Bearer new') {
      return new Response('%PDF-test', { headers: { 'Content-Type': 'application/pdf' } })
    }
    return new Response('{}', { status: 401 })
  }))
  const pdf = await apiBlob('/projects/p/papers/pdf/upload/file')
  expect(pdf.type).toBe('application/pdf')
  expect(pdf.size).toBe(9)
})

it('bounds response-body reading, not only response headers', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn((_url, init) => Promise.resolve({ status: 200, ok: true,
    json: () => hangUntilAborted(_url, init),
  })))
  const result = apiRequest('GET', '/projects').catch(e => e)
  await vi.advanceTimersByTimeAsync(30000)
  expect((await Promise.race([result, Promise.resolve(null)]))?.status).toBe(408)
})

it('a stalled token refresh times out without emitting session-expired or replaying the turn', async () => {
  vi.useFakeTimers()
  localStorage.setItem('seapp.session', JSON.stringify({ token: 'old', refreshToken: 'refresh', email: 'test@example.test', name: 'Test' }))
  const expired = vi.fn(); window.addEventListener('seapp:session-expired', expired)
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 401 })).mockImplementation(hangUntilAborted)
  vi.stubGlobal('fetch', fetchMock)
  const result = apiRequest('POST', '/projects/p/clarification/turns', { text: 'answer' }).catch(e => e)
  await vi.advanceTimersByTimeAsync(30000)
  expect((await Promise.race([result, Promise.resolve(null)]))?.status).toBe(408)
  expect(expired).not.toHaveBeenCalled()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  window.removeEventListener('seapp:session-expired', expired)
})

it('shares one token refresh between concurrent 401 responses and retries with the new token', async () => {
  vi.useFakeTimers()
  localStorage.setItem('seapp.session', JSON.stringify({ token: 'old', refreshToken: 'refresh', email: 'test@example.test', name: 'Test' }))
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/auth/refresh')) return new Response(JSON.stringify({ data: { accessToken: 'new', refreshToken: 'new-refresh' } }))
    if ((init.headers as Record<string, string>).Authorization === 'Bearer old') return new Response('{}', { status: 401 })
    return new Response(JSON.stringify({ data: { ok: true } }))
  })
  vi.stubGlobal('fetch', fetchMock)
  expect(await Promise.all([apiRequest('GET', '/projects'), apiRequest('GET', '/projects/p')])).toEqual([{ ok: true }, { ok: true }])
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(1)
})

it('only logs out after a definite refresh rejection, and preserves 204 responses', async () => {
  vi.useFakeTimers()
  localStorage.setItem('seapp.session', JSON.stringify({ token: 'old', refreshToken: 'refresh', email: 'test@example.test', name: 'Test' }))
  const expired = vi.fn(); window.addEventListener('seapp:session-expired', expired)
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response('{}', { status: 401 }))))
  await expect(apiRequest('GET', '/projects')).rejects.toMatchObject({ status: 401 })
  expect(expired).toHaveBeenCalledTimes(1)
  window.removeEventListener('seapp:session-expired', expired)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })))
  expect(await apiRequest('DELETE', '/projects/test')).toBeUndefined()
})

it('allows a streaming request to receive a JSON missing-session error', async () => {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const acceptsJson = new Headers(init.headers).get('Accept')?.includes('application/json')
    return Response.json({ message: 'SESSION_NOT_FOUND' }, { status: acceptsJson ? 404 : 401 })
  })
  vi.stubGlobal('fetch', fetchMock)
  await expect(apiEventStream('/projects/p/clarification/turns/stream', { text: 'idea' }, vi.fn()))
    .rejects.toMatchObject({ status: 404, message: 'SESSION_NOT_FOUND' })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('reuses the interrupted workflow run and clears it after receiving a result', async () => {
  const path = '/projects/checkpoint/gaps/g1/verification/stream'
  const key = `seapp.workflow-run:${path}`
  const ids: Array<string | null> = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    ids.push(new Headers(init.headers).get('X-Workflow-Run'))
    if (ids.length === 1) throw new TypeError('offline')
    return new Response('data: {"type":"result","data":{}}\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }))
  try {
    await expect(apiEventStream(path, {}, vi.fn(), 1000, true)).rejects.toThrow('offline')
    expect(localStorage.getItem(key)).toContain(ids[0])
    await apiEventStream(path, {}, vi.fn(), 1000, true)
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toEqual(ids[0])
    expect(localStorage.getItem(key)).toBeNull()
  } finally {
    localStorage.removeItem(key)
  }
})

it('keeps sign-in when a streaming request still returns 401 after a successful refresh', async () => {
  localStorage.setItem('seapp.session', JSON.stringify({ token: 'old', refreshToken: 'refresh', email: 'test@example.test', name: 'Test' }))
  const expired = vi.fn()
  window.addEventListener('seapp:session-expired', expired)
  try {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ data: { accessToken: 'new', refreshToken: 'next' } }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(apiEventStream('/projects/p/clarification/turns/stream', { text: 'idea' }, vi.fn()))
      .rejects.toMatchObject({ status: 401 })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(expired).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener('seapp:session-expired', expired)
  }
})

it('keeps SUGGESTIONS display content even if an older reply includes a question field', () => {
  const result = replyFromView({ displayText: full, reply: { ...structured, kind: 'SUGGESTIONS', question: 'older question' } } as ClarificationView, 'a')
  expect(result.text).toBe(full)
  expect(result.options).toEqual(structured.options)
})

it('keeps the formatted suggestion and its original value readable as text', () => {
  const option = '  Chấm theo mục — Ghi điểm riêng.\n• Đúng ý được một điểm.  '
  const reply = { kind: 'SUGGESTIONS', options: [option] }
  const displayText = '### 1. Chấm theo mục\n\nGhi điểm riêng.\n\n- Đúng ý được một điểm.'
  const message = toChatMessage({ id: 'a', sequence: 1, role: 'ASSISTANT', text: displayText, reply, timestamp: '' })
  store.bundle = { project: { id: 'p', originalIdea: 'Sleep and memory' }, messages: [message] }
  render(<ChatPanel onSend={vi.fn()} />)
  expect(screen.getByRole('heading', { name: '1. Chấm theo mục' })).toBeVisible()
  expect(screen.getByText(/Chấm theo mục — Ghi điểm riêng/, { selector: 'li' })).toBeVisible()
  expect(screen.queryByRole('button', { name: /Chấm theo mục — Ghi điểm riêng/ })).not.toBeInTheDocument()
})

it.each([false, true])('keeps each suggestion once as text (Clarify complete: %s)', (completed) => {
  const options = ['Chỉ tính ý trọn vẹn: thiếu vị trí được 0 điểm.', 'Cho điểm một phần: thiếu vị trí được 0,5 điểm.', 'Chấm riêng ai, làm gì và ở đâu.']
  const displayText = `3 hướng gợi ý từ hồ sơ hiện có (chưa xác nhận):\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}\nBạn có thể chọn một hướng, kết hợp hoặc yêu cầu điều chỉnh.`
  const reply = { kind: 'SUGGESTIONS', options, explanation: 'Đây là ví dụ, chưa phải thước đo đã chọn.' }
  const live = replyFromView({ displayText, reply } as ClarificationView, 'a')
  const saved = toChatMessage({ id: 'a', sequence: 2, role: 'ASSISTANT', text: displayText, reply, timestamp: '' })
  expect(saved).toEqual(live)
  store.bundle = { project: { id: 'p', originalIdea: 'Sleep and memory', stages: [{ id: 'clarify', status: completed ? 'completed' : 'in_progress' }] }, messages: [
    { id: 'u', role: 'user', text: 'Cho tôi 3 gợi ý' }, saved,
  ] }
  const onSend = vi.fn()
  const { container, rerender } = render(<ChatPanel onSend={onSend} />)
  for (const option of options) expect(container.textContent?.split(option).length).toBe(2)
  const explanationText = screen.getByText('Đây là ví dụ, chưa phải thước đo đã chọn.')
  expect(explanationText).toBeVisible()
  expect(container.querySelector('.agent-markdown p')).toBe(explanationText)
  expect(screen.queryByText('Giải thích thêm')).not.toBeInTheDocument()
  expect(container.querySelector('.agent-markdown ol')?.children).toHaveLength(3)
  expect(container.textContent).toContain('Bạn có thể chọn một hướng, kết hợp hoặc yêu cầu điều chỉnh.')
  expect(screen.queryByRole('button', { name: options[1], exact: true })).toBeNull()
  store.bundle.messages = [...store.bundle.messages, { id: 'u2', role: 'user', text: 'Để sau' }, { id: 'a2', role: 'agent', text: 'Bạn muốn tìm tài liệu trước không?' }]
  rerender(<ChatPanel onSend={onSend} />)
  for (const option of options) expect(container.textContent?.split(option).length).toBe(2)
  expect(container.querySelector('.agent-markdown ol')?.children).toHaveLength(3)
  expect(screen.queryByRole('button', { name: options[1], exact: true })).toBeNull()
})

it.each([
  ['QUESTION', 'Bạn muốn tìm hiểu vấn đề nào? Bạn có thể chọn hoặc sửa một ví dụ.'],
  ['SUGGESTIONS', '3 hướng gợi ý từ hồ sơ hiện có (chưa xác nhận):'],
  ['QUESTION', 'Về việc sinh viên trì hoãn làm bài, bạn muốn tìm hiểu điều gì cụ thể?'],
])('renders a routine %s with its original text and choices but no explanation block', (kind, text) => {
  const options = ['Một khó khăn cụ thể', 'Một yếu tố liên quan', 'Một điểm cần so sánh']
  const displayText = `${text}\n\n${options.map((option, i) => `${i + 1}. ${option}`).join('\n')}`
  const reply = { kind, question: kind === 'QUESTION' ? text : null, options, explanation: '' }
  const live = replyFromView({ displayText, reply } as ClarificationView, 'a')
  const saved = toChatMessage({ id: 'a', sequence: 1, role: 'ASSISTANT', text: displayText, reply, timestamp: '' })
  expect(saved).toEqual(live)
  store.bundle = { project: { id: 'p', originalIdea: text }, messages: [saved] }
  const { container } = render(<ChatPanel onSend={() => {}} />)
  expect(container.querySelector('.agent-markdown p')).toHaveTextContent(text)
  expect(container.querySelectorAll('.agent-markdown li')).toHaveLength(3)
  expect(container.querySelector('details')).toBeNull()
  for (const option of options) {
    expect(screen.getByText(option, { selector: 'li' })).toBeVisible()
    expect(screen.queryByRole('button', { name: option, exact: true })).not.toBeInTheDocument()
  }
})
