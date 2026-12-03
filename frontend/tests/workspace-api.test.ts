import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/api/http', () => ({ apiRequest: vi.fn(), apiBlob: vi.fn(), apiEventStream: vi.fn(), ApiError: class extends Error {
  constructor(message: string, readonly status: number) { super(message) }
} }))
vi.mock('../src/api/demo', () => ({ demoEnabled: () => false, demo: {} }))
import { ApiError, apiBlob, apiEventStream, apiRequest } from '../src/api/http'
import { askAgent, confirmPaperPdf, discoverProfileBenchmarks, getPaperPdfFile, getProject, getSearchBenchmarkEvidence, getSearchStage, inspectPaperPdf, intentOf, listPaperPdfEvidence, startBenchmarkPaperSearch, suggestPaperPdfBenchmarks } from '../src/api/client'
import type { ProjectBundle } from '../src/types'

beforeEach(() => {
  vi.mocked(apiRequest).mockReset()
  vi.mocked(apiEventStream).mockReset()
})

it('sends an inspected PDF as multipart and confirms the title through the project endpoint', async () => {
  const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
  const pending = { uploadId: 'upload', title: 'A paper', readStatus: 'read', reviewReasons: [],
    evidence: { benchmark: 'GSM8K', results: [], visual_observations: [] } }
  const saved = { ...pending, paperId: 'paper' }
  vi.mocked(apiRequest).mockResolvedValueOnce(pending).mockResolvedValueOnce(saved).mockResolvedValueOnce([saved])
  expect(await inspectPaperPdf('p', file, 'GSM8K')).toEqual(pending)
  const [method, path, body] = vi.mocked(apiRequest).mock.calls[0]
  expect([method, path]).toEqual(['POST', '/projects/p/papers/pdf/inspect'])
  expect(body).toBeInstanceOf(FormData)
  expect((body as FormData).get('file')).toBe(file)
  expect((body as FormData).get('benchmark')).toBe('GSM8K')
  expect(await confirmPaperPdf('p', 'upload', 'A paper')).toEqual(saved)
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'POST', '/projects/p/papers/pdf/upload/confirm', { title: 'A paper' })
  expect(await listPaperPdfEvidence('p', 'MATH 500')).toEqual([saved])
  expect(apiRequest).toHaveBeenNthCalledWith(3, 'GET', '/projects/p/papers/pdf?benchmark=MATH+500')
})

it('loads the uploaded PDF as binary and the original search evidence as its own snapshot', async () => {
  const blob = new Blob(['%PDF-test'], { type: 'application/pdf' })
  const evidence = { benchmark: 'GSM8K', ranking_scope: 'latest_window', results: [] }
  vi.mocked(apiBlob).mockResolvedValueOnce(blob)
  vi.mocked(apiRequest).mockResolvedValueOnce({ benchmarkSota: [evidence] })
  expect(await getPaperPdfFile('p', 'upload')).toBe(blob)
  expect(apiBlob).toHaveBeenCalledExactlyOnceWith('/projects/p/papers/pdf/upload/file')
  expect(await getSearchBenchmarkEvidence('older')).toEqual([evidence])
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('GET', '/literature-searches/older')
})

it('distinguishes an empty baseline outcome from a historical search stage', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ results: [], benchmarkBaselines: [] })
    .mockResolvedValueOnce({ results: [], benchmarkBaselines: null })
  expect(await getSearchStage('current', 'RANKED')).toMatchObject({ papers: [], benchmarkBaselines: [] })
  expect((await getSearchStage('historical', 'RANKED')).benchmarkBaselines).toBeUndefined()
})

it('uses the scoped benchmark route and preserves the selected scope when starting a paper search', async () => {
  const choice = { plan: { name: 'JevBench', task: 'Decision tasks' }, query: 'System One', scope: 'Decision models',
    survey: true, fields: { setting: { value: 'Typing' } } }
  vi.mocked(apiRequest).mockResolvedValueOnce([choice]).mockResolvedValueOnce({ id: 'run', status: 'RUNNING' })
    .mockResolvedValueOnce({ id: 'run', status: 'RUNNING', results: [], benchmarkBaselines: [] })
  expect(await discoverProfileBenchmarks('project')).toEqual([choice])
  expect(await startBenchmarkPaperSearch('project', choice)).toEqual({ id: 'run', status: 'RUNNING' })
  expect(await getSearchStage('run', 'RANKED')).toMatchObject({ status: 'RUNNING' })
  expect(vi.mocked(apiRequest).mock.calls.map(call => call.slice(0, 3))).toEqual([
    ['POST', '/projects/project/literature-searches/benchmarks', {}],
    ['POST', '/projects/project/literature-searches/benchmark-runs', choice],
    ['GET', '/literature-searches/run?view=RANKED'],
  ])
})

it('sends the PDF alone as multipart for benchmark suggestions', async () => {
  const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
  const suggestions = [{ benchmark: 'MATH', page: 5 }]
  vi.mocked(apiRequest).mockResolvedValueOnce(suggestions)
  expect(await suggestPaperPdfBenchmarks('p', file)).toEqual(suggestions)
  const [method, path, body] = vi.mocked(apiRequest).mock.calls[0]
  expect([method, path]).toEqual(['POST', '/projects/p/papers/pdf/benchmark-suggestions'])
  expect(Array.from((body as FormData).entries())).toEqual([['file', file]])
})

it('keeps M4/M5 load failures distinct from legitimately empty data', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (path.endsWith('/matrix') || path.endsWith('/gaps')) throw new Error('Server unavailable')
    if (path === '/projects/project') return { id: 'project', title: 'Test', domain: null, originalIdea: 'Idea', currentStage: 'GAP_DISCOVERY', stages: [], updatedAt: '2026-11-05' }
    if (path.endsWith('/papers') || path.endsWith('/directions')) return []
    return null
  })
  const bundle = await getProject('project')
  expect(bundle?.loadErrors).toEqual({ matrix: true, gaps: true })
  expect(bundle?.gaps).toEqual([])
})

it('restores an automatically saved paper report without a blank user message', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (path === '/projects/project') return {
      id: 'project', title: 'Test', currentStage: 'LITERATURE_DISCOVERY', stages: [],
    }
    if (path.endsWith('/chat/messages')) return [{ id: 'auto', userText: '', section: 'papers',
      text: 'Tự động tìm bài sau khi xác nhận hồ sơ', createdAt: '2026-11-23T08:00:00Z' }]
    if (path.endsWith('/papers') || path.endsWith('/gaps') || path.endsWith('/directions')) return []
    return null
  })
  expect((await getProject('project'))?.messages).toMatchObject([
    { id: 'auto', role: 'agent', text: 'Tự động tìm bài sau khi xác nhận hồ sơ', resultTab: 'papers' },
  ])
})

it('searches with the profile query and falls back to the plain idea when that finds nothing', async () => {
  const { askAgent } = await import('../src/api/client')
  const sent: string[] = []
  vi.mocked(apiRequest).mockImplementation(async (_m, path, body) => {
    if (path.endsWith('/literature-searches')) { sent.push((body as { query: string }).query); return { results: sent.length === 1 ? [] : [{ paper: { id: 'n1' } }] } }
    return undefined
  })
  const bundle = {
    project: { id: 'p', originalIdea: 'plain idea', stages: [{ id: 'clarify', status: 'completed' }] },
    papers: [], analyses: [], gaps: [], directions: [], messages: [], clarification: { searchQuery: '("a" OR "b") AND "c"' },
  } as never
  const reply = await askAgent(bundle, 'Find papers')
  expect(sent).toEqual(['("a" OR "b") AND "c"', 'plain idea'])
  expect(reply.message.text).toContain('1 new paper was added')
})

const bundle = {
  project: { id: 'p', originalIdea: 'Sleep and memory', stages: [{ id: 'clarify', status: 'completed' }] },
  papers: [], analyses: [], gaps: [], directions: [], messages: [],
} as unknown as ProjectBundle

const savedEvidence = [{ label: 'E1', title: 'Source paper', claim: 'Related context', quote: 'Verbatim line.', url: 'https://example.org/paper' }]
const savedCompare = { id: 'compare-evidence', userText: 'So sánh bài báo', text: 'Nhận xét [E1]', section: 'matrix',
  createdAt: '2026-11-24T05:00:00Z', evidenceReferences: savedEvidence }

it('restores the evidence snapshot with the original saved report', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (path === '/projects/p') return { id: 'p', title: 'Test', currentStage: 'GAP_DISCOVERY', stages: [] }
    if (path.endsWith('/chat/messages')) return [savedCompare]
    if (path.endsWith('/papers') || path.endsWith('/gaps') || path.endsWith('/directions')) return []
    return null
  })
  expect((await getProject('p'))?.messages.at(-1)).toMatchObject({
    id: savedCompare.id, text: savedCompare.text, evidenceReferences: savedEvidence,
  })
})

it.each([false, true])('passes the verified gap ID and reads report citation metadata (streaming: %s)', async (streaming) => {
  const turn = { ...savedCompare, id: 'verify-evidence', section: 'gaps' }
  vi.mocked(apiRequest)
    .mockResolvedValueOnce([{ id: 'g1' }])
    .mockResolvedValueOnce({ gapId: 'g1', snapshotId: 'snapshot-1', gapTitle: 'Gap', status: 'NEEDS_REVIEW', knownLimitations: [], papers: [], directions: [] })
    .mockResolvedValueOnce(turn)
  if (streaming) vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, receive) => { receive({ type: 'done', turn }) })
  const result = await askAgent(bundle, 'Verify this gap', 'g1', streaming ? vi.fn() : undefined)
  if (streaming) {
    expect(apiEventStream).toHaveBeenCalledWith('/projects/p/chat/report/stream', expect.objectContaining({
      section: 'gaps', verificationGapId: 'g1', verificationSnapshotId: 'snapshot-1',
    }), expect.any(Function))
  } else {
    expect(apiRequest).toHaveBeenNthCalledWith(3, 'POST', '/projects/p/chat/report', expect.objectContaining({
      section: 'gaps', verificationGapId: 'g1', verificationSnapshotId: 'snapshot-1',
    }))
  }
  expect(result.message).toMatchObject({ id: turn.id, evidenceReferences: savedEvidence })
})

it('does not count an earlier selected M6 direction as a new proposal', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce([{ id: 'g1' }])
    .mockResolvedValueOnce({ gapId: 'g1', gapTitle: 'Gap', status: 'NEEDS_REVIEW', knownLimitations: [], papers: [],
      directions: [{ id: 'd1', title: 'Prior M6 direction', selection: 'SELECTED', verificationProposal: true }] })
    .mockResolvedValueOnce({ ...savedCompare, section: 'gaps' })

  await askAgent(bundle, 'Verify this gap', 'g1')

  expect(apiRequest).toHaveBeenNthCalledWith(3, 'POST', '/projects/p/chat/report', expect.objectContaining({
    executionNote: expect.stringContaining('No research directions were proposed from this result.'),
  }))
})

it('lets the workspace planner resolve verification in natural chat', async () => {
  const withGaps = { ...bundle, gaps: [{ id: 'g2', title: 'Second gap' }, { id: 'g1', title: 'First gap' }],
    messages: [{ id: 'report-1', role: 'agent', resultTab: 'gaps', text: 'Saved report',
      gapReferences: [{ id: 'g1', title: 'First gap' }, { id: 'g2', title: 'Second gap' }] }],
  } as ProjectBundle
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'verify_gap', gap_id: null }).mockResolvedValueOnce([
    { id: 'g3', title: 'New gap' }, { id: 'g2', title: 'Second gap' }, { id: 'g1', title: 'First gap' },
  ])
  const reply = await askAgent(withGaps, 'Kiểm chứng đi')
  expect(apiRequest).toHaveBeenNthCalledWith(1, 'POST', '/projects/p/chat/plan', { text: 'Kiểm chứng đi', gapReportId: 'report-1' })
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'GET', '/projects/p/gaps')
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(reply.message.gapOptions?.map(option => option.id)).toEqual(['g1', 'g2', 'g3'])
  expect(reply.message.text).toContain('Which gap do you want to verify')
})

it('uses the open gap as planner context and refuses to verify a removed gap', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'verify_gap', gap_id: 'removed' }).mockResolvedValueOnce([])
  const reply = await askAgent(bundle, 'Kiểm chứng đi', undefined, undefined, false, 'removed')
  expect(apiRequest).toHaveBeenNthCalledWith(1, 'POST', '/projects/p/chat/plan', { text: 'Kiểm chứng đi', activeGapId: 'removed' })
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'GET', '/projects/p/gaps')
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(reply.message.text).toContain('no longer available')
})

it('keeps same-second gap report order and does not guess ordinals from a legacy report', async () => {
  const refs = [{ id: 'g1', title: 'First gap' }]
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (path === '/projects/p') return {
      id: 'p', title: 'Test', originalIdea: 'Idea', currentStage: 'GAP_DISCOVERY',
      stages: [{ stage: 'IDEA_CLARIFICATION', status: 'COMPLETED' }],
    }
    if (path.endsWith('/chat/messages')) return [
      { id: 'older', userText: 'old', text: 'Numbered', section: 'gaps', createdAt: '2026-11-23T08:00:00.123Z', gapReferences: refs },
      { id: 'newer', userText: 'new', text: 'Legacy', section: 'gaps', createdAt: '2026-11-23T08:00:00.123456Z' },
    ]
    if (path.endsWith('/papers') || path.endsWith('/gaps') || path.endsWith('/directions')) return []
    if (path.endsWith('/chat/plan')) return { action: 'verify_gap', gap_id: null }
    return null
  })
  const reloaded = (await getProject('p'))!
  expect(reloaded.messages.at(-1)?.id).toBe('newer')
  await askAgent(reloaded, 'Kiểm chứng gap số 1')
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/p/chat/plan', { text: 'Kiểm chứng gap số 1' })
})

it.each([
  ['Tìm bài báo', 'papers'], ['So sánh bài báo', 'compare'],
  ['Tìm khoảng trống nghiên cứu', 'gaps'], ['Gợi ý hướng nghiên cứu', 'directions'],
])('routes the Vietnamese quick reply "%s" before keyword matching', (text, intent) => {
  expect(intentOf(text)).toBe(intent)
})

it('reports a real search in Vietnamese without an extra model request, even during clarification', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ results: [{ paper: { id: 'new' } }] }).mockResolvedValueOnce(undefined)
  const pending = { ...bundle, project: { ...bundle.project, stages: [{ id: 'clarify', status: 'in_progress' }] } } as ProjectBundle
  const result = await askAgent(pending, 'Tìm bài báo')
  expect(result).toMatchObject({ tab: 'papers', reload: true })
  expect(result.message.text).toContain('1 new paper was added')
  expect(result.message.text).toContain('Sleep and memory')
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(apiRequest).toHaveBeenNthCalledWith(1, 'POST', '/projects/p/literature-searches', { query: 'Sleep and memory' })
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'POST', '/projects/p/papers/new')
})

it('reports empty searches and search failures in Vietnamese', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ results: [] })
  expect((await askAgent(bundle, 'Tìm bài báo')).message.text).toContain('Semantic Scholar returned 0 papers')
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('source unavailable'))
  expect((await askAgent(bundle, 'Tìm bài báo')).message.text).toContain('The literature search did not succeed')
})

it('offers Vietnamese commands and keeps the clarification response unchanged', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'respond', message: 'Bạn muốn làm gì tiếp?' })
  const help = await askAgent(bundle, 'Trợ giúp')
  expect(help.message.options).toEqual(['Find papers', 'Compare methods', 'Show research gaps', 'Suggest directions'])
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/p/chat/plan', { text: 'Trợ giúp' })
  vi.mocked(apiRequest).mockResolvedValueOnce({ displayText: 'Nội dung model: AI tutoring', reply: null })
  const pending = { ...bundle, project: { ...bundle.project, stages: [] } }
  expect((await askAgent(pending, 'Đối tượng là sinh viên')).message.text).toBe('Nội dung model: AI tutoring')
})

it('streams clarification drafts and only returns choices from the saved turn', async () => {
  const pending = { ...bundle, project: { ...bundle.project, stages: [] } }
  const update = vi.fn()
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'status', text: 'Đang soạn…' })
    emit({ type: 'text', delta: 'Câu nháp' })
    emit({ type: 'reset' })
    emit({ type: 'done', view: { displayText: 'Câu đã lưu', reply: { kind: 'QUESTION', question: 'Câu đã lưu', options: ['Gợi ý'] } } })
  })
  expect((await askAgent(pending, 'Giúp tôi làm rõ', undefined, update)).message).toMatchObject({
    text: 'Câu đã lưu', options: ['Gợi ý'],
  })
  expect(update.mock.calls.flat().map(({ type }) => type)).toEqual(['status', 'status', 'text', 'reset'])
  expect(update).toHaveBeenCalledWith({ type: 'status', scope: 'clarification', text: 'Đang soạn…' })
  expect(apiRequest).not.toHaveBeenCalled()
})

it('clears an interrupted clarification draft without replaying the mutation', async () => {
  const pending = { ...bundle, project: { ...bundle.project, stages: [] } }
  const update = vi.fn()
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'text', delta: 'Chưa lưu' })
  })
  const result = await askAgent(pending, 'Giúp tôi làm rõ', undefined, update)
  expect(result.reload).toBe(true)
  expect(result.message.text).not.toContain('Chưa lưu')
  expect(update).toHaveBeenLastCalledWith({ type: 'reset' })
  expect(apiEventStream).toHaveBeenCalledTimes(1)
  expect(apiRequest).not.toHaveBeenCalled()
})

it('opens a missing session and streams the original idea without treating it as a tool command', async () => {
  vi.mocked(apiEventStream).mockRejectedValueOnce(new ApiError('Missing session', 404))
    .mockImplementationOnce(async (_path, _body, emit) => {
      emit({ type: 'done', view: { displayText: 'Câu hỏi đã lưu' } })
    })
  const result = await askAgent(bundle, 'Tìm bài báo', undefined, vi.fn(), true)
  expect(result.message.text).toBe('Câu hỏi đã lưu')
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('POST', '/projects/p/clarification/session')
  expect(apiEventStream).toHaveBeenCalledTimes(2)
  expect(vi.mocked(apiEventStream).mock.calls[0][1]).toEqual(vi.mocked(apiEventStream).mock.calls[1][1])
})

it('reuses the first turn id after an interrupted stream and gives a cancelled turn a new id', async () => {
  const values = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  })
  try {
    const { cancelClarification } = await import('../src/api/client')
    vi.mocked(apiEventStream)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async (_path, _body, emit) => {
        emit({ type: 'done', view: { displayText: 'Câu hỏi đã lưu' } })
      })
    const send = () => askAgent(bundle, 'A first idea', undefined, vi.fn(), true)
    await expect(send()).rejects.toMatchObject({ status: 0 })
    await expect(send()).rejects.toMatchObject({ status: 0 })
    await cancelClarification(bundle.project.id)
    await expect(send()).resolves.toMatchObject({ message: { text: 'Câu hỏi đã lưu' } })
    const ids = vi.mocked(apiEventStream).mock.calls.map(([, body]) => (body as { clientTurnId: string }).clientTurnId)
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('uses the model-selected IDs to select ten existing papers and compare instead of searching again', async () => {
  const papers = Array.from({ length: 12 }, (_, i) => ({ id: `paper-${i}`, selection: 'candidate' }))
  const ids = papers.slice(0, 10).map((p) => p.id)
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'compare_papers', paper_ids: ids }).mockImplementation(async (_m, path, body) => path.endsWith('/chat/report')
    ? { id: 'saved', text: `Đã phân tích 10 bài báo\n\n| Bài | Kết quả |\n| --- | --- |\n| A | B |`, section: 'matrix', createdAt: '2026-11-15' } : undefined)
  const result = await askAgent({ ...bundle, papers } as ProjectBundle, 'bạn tự chọn 10 bài đầu cho tôi rồi qua compare đồ đi')
  expect(result).toMatchObject({ tab: 'matrix', reload: true })
  expect(result.message.text).toContain('Đã phân tích 10 bài báo')
  expect(vi.mocked(apiRequest).mock.calls.filter(([method]) => method === 'PATCH')).toHaveLength(10)
  expect(vi.mocked(apiRequest).mock.calls.filter(([, path]) => path.endsWith('/analyze'))).toHaveLength(10)
  expect(vi.mocked(apiRequest).mock.calls.some(([, path]) => path.endsWith('/literature-searches'))).toBe(false)
})

it('passes the planned date cutoff and newest ordering to the actual search without a response-generation call', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'search_papers', query: null, published_after: '2024-11-15', newest: true, limit: 100 })
    .mockResolvedValueOnce({ results: [] })
  await askAgent(bundle, 'search bài báo mới nhất đi trong 2 năm trở lại đi')
  expect(apiRequest).toHaveBeenLastCalledWith('POST', '/projects/p/literature-searches', {
    query: 'Sleep and memory', fromPublicationDate: '2024-11-15', newest: true, perPage: 100,
  })
  expect(apiRequest).toHaveBeenCalledTimes(2)
})

it('sends citation controls and distinguishes retrieved papers from already-linked papers', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({
    action: 'search_papers', published_after: '2023-11-23', newest: false, most_cited: true, min_citations: 20, limit: 5,
  }).mockResolvedValueOnce({ results: [{ paper: { id: 'known' } }, { paper: { id: 'linked-elsewhere' } }] })
    .mockResolvedValueOnce({ newlyLinked: false })
  const reply = await askAgent({ ...bundle, papers: [{ id: 'known' }] } as ProjectBundle,
    'Lấy 5 bài có ít nhất 20 cite trong ba năm gần đây, xếp cite cao trước')
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'POST', '/projects/p/literature-searches', {
    query: 'Sleep and memory', fromPublicationDate: '2023-11-23', newest: false,
    mostCited: true, minCitations: 20, perPage: 5,
  })
  expect(apiRequest).toHaveBeenCalledTimes(3)
  expect(reply.message.text).toContain('Semantic Scholar returned 2 papers')
  expect(reply.message.text).toContain('0 new papers were added')
  expect(reply.message.text).not.toContain('could not be added to the project')
})

it('does not fall back to a keyword mutation when planning fails or the model names an unknown paper', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('model unavailable'))
  expect((await askAgent(bundle, 'chọn 10 bài rồi compare')).reload).toBe(true)
  expect(apiRequest).toHaveBeenCalledTimes(1)
  vi.mocked(apiRequest).mockReset().mockResolvedValueOnce({ action: 'compare_papers', paper_ids: ['unknown'] })
  await askAgent(bundle, 'so sánh bài này')
  expect(apiRequest).toHaveBeenCalledTimes(1)
})

it('does not report failed paper links as successful additions', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ results: [{ paper: { id: 'new' } }] }).mockRejectedValueOnce(new Error('link failed'))
  const result = await askAgent(bundle, 'Tìm bài báo')
  expect(result.message.text).toContain('1 paper could not be added to the project')
  expect(result.reload).toBe(false)
})

it('stops before analysis and reloads if selecting the requested papers only partly succeeds', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'compare_papers', paper_ids: ['one', 'two'] })
    .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('selection failed'))
  const result = await askAgent({ ...bundle, papers: [{ id: 'one', selection: 'candidate' }, { id: 'two', selection: 'candidate' }] } as ProjectBundle, 'chọn hai bài rồi so sánh')
  expect(result.reload).toBe(true)
  expect(vi.mocked(apiRequest).mock.calls.some(([, path]) => path.endsWith('/analyze'))).toBe(false)
})

it('preserves slash arguments through planning and the persisted report without generating twice', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_method, path, body) => {
    if (path.endsWith('/chat/plan')) return { action: 'compare_papers', paper_ids: null }
    if (path.endsWith('/chat/report')) return { id: 'report-id', userText: '/compare tập trung vào phương pháp', section: 'matrix', createdAt: '2026-11-15', text: 'Nhận xét\n\n| Paper | Method |\n|---|---|\n| A | RCT |' }
    return undefined
  })
  const b = { ...bundle, papers: [], analyses: [{ paperId: 'A' }] } as unknown as ProjectBundle
  const result = await askAgent(b, '/compare tập trung vào phương pháp')
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/p/chat/plan', { text: 'Compare methods. tập trung vào phương pháp' })
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/p/chat/report', expect.objectContaining({ text: '/compare tập trung vào phương pháp', section: 'matrix' }))
  expect(vi.mocked(apiRequest).mock.calls.filter(([, path]) => path.endsWith('/chat/report'))).toHaveLength(1)
  expect(result.message).toMatchObject({ id: 'report-id', resultTab: 'matrix' })
  expect(result.message.text).toContain('| A | RCT |')
})

it('rejects a different planned tool behind an explicit slash command before any mutation', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'search_papers', query: 'wrong action' })
  await expect(askAgent(bundle, '/compare phương pháp')).rejects.toThrow('does not match the selected command')
  expect(apiRequest).toHaveBeenCalledTimes(1)
})

it('keeps failed report persistence separate from completed analysis and never repeats mutations', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_m, path) => {
    if (path.endsWith('/chat/report')) throw new Error('write failed')
    return undefined
  })
  const result = await askAgent({ ...bundle, papers: [{ id: 'A', selection: 'selected' }], analyses: [] } as unknown as ProjectBundle, '/compare')
  expect(result.message.text).toContain('The message with the table could not be created or saved')
  expect(result.message.text).toContain('Analysed 1 paper')
  expect(vi.mocked(apiRequest).mock.calls.filter(([, path]) => path.endsWith('/analyze'))).toHaveLength(1)
})

it('reloads immutable report messages instead of rebuilding them from the current matrix', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_m, path) => {
    if (path === '/projects/project') return { id: 'project', title: 'Test', domain: null, originalIdea: 'Idea', currentStage: 'PAPER_ANALYSIS', stages: [], updatedAt: '2026-11-15' }
    if (path.endsWith('/chat/messages')) return [{ id: 'saved', userText: '/compare phương pháp', section: 'matrix', createdAt: '2026-11-15', text: '| A | Original value |' }]
    if (path.endsWith('/papers') || path.endsWith('/gaps') || path.endsWith('/directions')) return []
    return null
  })
  const reloaded = await getProject('project')
  expect(reloaded!.analyses).toEqual([])
  expect(reloaded!.messages).toEqual([
    expect.objectContaining({ role: 'user', text: '/compare phương pháp' }),
    expect.objectContaining({ id: 'saved', text: '| A | Original value |', resultTab: 'matrix' }),
  ])
})

it('marks unavailable report history separately from an empty conversation', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_m, path) => {
    if (path === '/projects/project') return { id: 'project', title: 'Test', domain: null, originalIdea: 'Idea', currentStage: 'PAPER_ANALYSIS', stages: [], updatedAt: '2026-11-15' }
    if (path.endsWith('/chat/messages')) throw new Error('history unavailable')
    if (path.endsWith('/papers') || path.endsWith('/gaps') || path.endsWith('/directions')) return []
    return null
  })
  expect((await getProject('project'))!.loadErrors?.chat).toBe(true)
})

const sourceMetadata = {
  sourceProvider: 'openalex', externalId: 'W1', title: 'Original English title', authors: ['Alice'],
  publicationYear: 2025, venue: 'Test venue', doi: '10.1234/test', sourceUrl: 'https://example.org/paper',
  abstractText: 'Original abstract.', citationCount: 0,
}

it('looks up a DOI and displays original source metadata without adding or selecting papers', async () => {
  const plan = { action: 'get_paper_details', paper_id: null, doi: '10.1234/test' }
  vi.mocked(apiRequest).mockResolvedValueOnce(plan).mockResolvedValueOnce([{ id: null, metadata: sourceMetadata }])
  const reply = await askAgent(bundle, 'Tra DOI 10.1234/test')
  expect(apiRequest).toHaveBeenLastCalledWith('POST', '/projects/p/chat/sources', plan)
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(reply.message.text).toContain('Original English title')
  expect(reply.message.text).toContain('Original abstract.')
  expect(reply.message.text).toContain('0 citations')
  expect(reply.message.text).toContain('Source: openalex')
  expect(reply.message.text).toContain('not a full-text analysis')
  expect(reply.reload).toBe(false)
  expect(reply.tab).toBeUndefined()
})

it.each(['citations', 'references'] as const)('traverses %s, links only new candidates and keeps previous choices', async (relation) => {
  const plan = { action: 'explore_citations', paper_id: 'seed', relation, limit: 3 }
  vi.mocked(apiRequest).mockResolvedValueOnce(plan).mockResolvedValueOnce([
    { id: 'already', metadata: sourceMetadata }, { id: 'new', metadata: sourceMetadata }, { id: 'new', metadata: sourceMetadata },
  ]).mockResolvedValue(undefined)
  const project = { ...bundle, papers: [{ id: 'already', selection: 'excluded' }, { id: 'seed', selection: 'selected' }] } as ProjectBundle
  const reply = await askAgent(project, 'Khám phá trích dẫn')
  expect(apiRequest).toHaveBeenCalledTimes(3)
  expect(apiRequest).toHaveBeenLastCalledWith('POST', '/projects/p/papers/new')
  expect(reply).toMatchObject({ tab: 'papers', reload: true })
  expect(reply.message.text).toContain(relation === 'citations' ? 'Papers that cite the original' : 'Papers cited by the original')
  expect(reply.message.text).toContain('Added 1 new candidate paper')
  expect(reply.message.text).toContain('does not show agreement or disagreement')
  expect(project.papers.map((p) => p.selection)).toEqual(['excluded', 'selected'])
})

it('passes positive/negative recommendation seeds through and reports failed additions accurately', async () => {
  const plan = { action: 'recommend_papers', paper_ids: ['seed'], exclude_paper_ids: ['avoid'], limit: 2 }
  vi.mocked(apiRequest).mockResolvedValueOnce(plan).mockResolvedValueOnce([
    { id: 'new1', metadata: sourceMetadata }, { id: 'new2', metadata: sourceMetadata },
  ]).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('link failed'))
  const reply = await askAgent(bundle, 'Tìm bài tương tự, tránh bài thứ hai')
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'POST', '/projects/p/chat/sources', plan)
  expect(reply.message.text).toContain('Added 1 new candidate paper')
  expect(reply.message.text).toContain('1 paper could not be added')
  expect(reply.reload).toBe(true)
  expect(vi.mocked(apiRequest).mock.calls.some(([method]) => method === 'PATCH')).toBe(false)
})

it('does not fabricate papers when discovery returns no results or fails', async () => {
  const plan = { action: 'recommend_papers', paper_ids: ['seed'], exclude_paper_ids: [], limit: 2 }
  vi.mocked(apiRequest).mockResolvedValueOnce(plan).mockResolvedValueOnce([])
  expect((await askAgent(bundle, 'Tìm bài liên quan')).message.text).toContain('The source returned no matching papers')
  expect(apiRequest).toHaveBeenCalledTimes(2)
  vi.mocked(apiRequest).mockReset().mockResolvedValueOnce(plan).mockRejectedValueOnce(new Error('provider failed'))
  const failed = await askAgent(bundle, 'Tìm bài liên quan')
  expect(failed.message.text).not.toContain('Added')
  expect(apiRequest).toHaveBeenCalledTimes(2)
})

it('escapes source metadata as text and never turns an unsafe source URL into a link', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'get_paper_details', paper_id: 'seed', doi: null })
    .mockResolvedValueOnce([{ id: 'seed', metadata: { ...sourceMetadata, title: '[not a link](javascript:alert(1))', sourceUrl: 'javascript:alert(1)', abstractText: '<script>bad</script> $notMath$' } }])
  const reply = await askAgent(bundle, 'Xem bài đầu')
  expect(reply.message.text).toContain('\\[not a link\\]')
  expect(reply.message.text).toContain('\\<script\\>')
  expect(reply.message.text).toContain('\\$notMath\\$')
  expect(reply.message.text).not.toContain('[Open source]')
})

it('streams the slash-paper narrative after the real search and returns the saved table', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ id: 'search-1', results: [{ paper: { id: 'new' } }] })
    .mockResolvedValueOnce(undefined)
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, receive) => {
    receive({ type: 'text', delta: 'Một nghiên cứu' })
    receive({ type: 'done', turn: { id: 'saved', text: 'Một nghiên cứu\n\n| Bài báo | Năm |', section: 'papers', createdAt: '2026-11-19' } })
  })
  const updates = vi.fn()
  const result = await askAgent(bundle, '/papers', undefined, updates)
  expect(updates.mock.calls.map(([update]) => update)).toEqual([
    { type: 'status', text: 'Searching Semantic Scholar for papers…' },
    { type: 'status', text: 'Semantic Scholar returned 1 paper. Adding candidates…' },
    { type: 'status', text: 'Writing a summary of the results…' },
    { type: 'text', delta: 'Một nghiên cứu' },
  ])
  expect(result).toMatchObject({ tab: 'papers', reload: true, message: { id: 'saved', text: expect.stringContaining('| Bài báo | Năm |') } })
  expect(apiRequest).toHaveBeenCalledTimes(2)
})

it('emits actual compare progress and streams the saved report without a second analysis', async () => {
  const selected = { ...bundle, papers: [{ id: 'p1', selection: 'selected' }, { id: 'p2', selection: 'selected' }] } as ProjectBundle
  vi.mocked(apiRequest).mockResolvedValue(undefined)
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, receive) => {
    receive({ type: 'text', delta: 'Các phương pháp' })
    receive({ type: 'done', turn: { id: 'matrix-turn', section: 'matrix', text: 'Bảng đã lưu', createdAt: '2026-11-19' } })
  })
  const update = vi.fn()
  const result = await askAgent(selected, '/compare', undefined, update)
  expect(update.mock.calls.map(([event]) => event)).toEqual([
    { type: 'status', text: 'Analysing paper 1/2…' },
    { type: 'status', text: 'Analysing paper 2/2 · 1 done…' },
    { type: 'status', text: 'Preparing the table and writing the report…' },
    { type: 'text', delta: 'Các phương pháp' },
  ])
  expect(result.message).toMatchObject({ id: 'matrix-turn', resultTab: 'matrix' })
  expect(apiRequest).toHaveBeenCalledTimes(2)
})

it('streams the selected Cityscapes snapshot even with an empty reading bag', async () => {
  const selection = { searchId: 'city-search', benchmark: 'Cityscapes' }
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, receive) => {
    receive({ type: 'done', turn: savedCompare })
  })

  const result = await askAgent(bundle, '/compare', undefined, vi.fn(), undefined, undefined, selection)

  expect(apiEventStream).toHaveBeenCalledWith('/projects/p/chat/report/stream',
    expect.objectContaining({ section: 'matrix', benchmarkSelection: selection }), expect.any(Function))
  expect(result.message.resultTab).toBe('matrix')
})

it.each([
  ['/gaps', 'gaps', 'Cross-checking the analysed papers for gaps…'],
  ['/directions', 'directions', 'Preparing the table and writing the report…'],
])('shows the active operation and streams the saved %s report', async (command, section, status) => {
  const populated = { ...bundle, analyses: [{}], directions: [{}] } as ProjectBundle
  vi.mocked(apiRequest).mockResolvedValueOnce([])
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, receive) => {
    receive({ type: 'text', delta: 'Nhận xét đang viết' })
    receive({ type: 'done', turn: { id: 'research-turn', section, text: 'Bảng đã lưu', createdAt: '2026-11-19' } })
  })
  const update = vi.fn()
  const result = await askAgent(populated, command, undefined, update)
  expect(update).toHaveBeenCalledWith({ type: 'status', text: status })
  expect(update).toHaveBeenCalledWith({ type: 'text', delta: 'Nhận xét đang viết' })
  expect(result.message).toMatchObject({ id: 'research-turn', resultTab: section })
})

it('shows planner and citation lookup as separate operations', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ action: 'explore_citations', paper_id: 'paper', relation: 'citations', limit: 5 })
    .mockResolvedValueOnce([])
  const update = vi.fn()
  await askAgent(bundle, 'Xem các bài trích dẫn', undefined, update)
  expect(update.mock.calls.map(([event]) => event.text)).toEqual([
    'Reading the request and choosing an action…',
    'Looking up the citation network…',
  ])
})
