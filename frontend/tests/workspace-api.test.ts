import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/api/http', () => ({ apiRequest: vi.fn(), apiBlob: vi.fn(), apiEventStream: vi.fn(), ApiError: class extends Error {
  constructor(message: string, readonly status: number) { super(message) }
} }))
vi.mock('../src/api/demo', () => ({ demoEnabled: () => false, demo: {} }))
import { ApiError, apiBlob, apiEventStream, apiRequest } from '../src/api/http'
import { askAgent, discoverBenchmarkSuggestions, getPaperGraph, getPaperPdfFile, getProject, getSearchBenchmarkEvidence, getSearchStage, listPaperPdfs, listProjectHistory, searchAfterClarification, searchOpenAlexPapers, uploadPaperPdf } from '../src/api/client'
import type { ProjectBundle } from '../src/types'

beforeEach(() => {
  vi.mocked(apiRequest).mockReset()
  vi.mocked(apiEventStream).mockReset()
})

it('loads every history page and propagates failures', async () => {
  const event = (id: string) => ({ id, timestamp: '2026-11-01T10:00:00Z', actor: 'USER', stage: null, title: id, detail: null })
  vi.mocked(apiRequest).mockResolvedValueOnce({ content: [event('a')], last: false }).mockResolvedValueOnce({ content: [event('b')], last: true })
  expect((await listProjectHistory('p')).map((e) => e.id)).toEqual(['a', 'b'])
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'GET', '/projects/p/history?page=1&size=20')
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('offline'))
  await expect(listProjectHistory('p')).rejects.toThrow('offline')
})

it('builds only direct citation links when the API has no similarity data', async () => {
  const seed = { id: 'local-id', title: 'Seed', year: 2020, citationCount: 10 }
  const other = { id: 'W2', title: 'Related paper', year: 2019, publicationPeriod: '2019', citationCount: 2 }
  vi.mocked(apiRequest).mockResolvedValueOnce({
    paperId: 'W1', publicationPeriod: '2020-06', citations: [other, other], references: [{ ...other, id: 'W3' }],
  })
  expect(await getPaperGraph('project', seed)).toEqual({
    seedId: 'W1', similarityAvailable: false,
    graph: {
      papers: [{ ...seed, id: 'W1', publicationPeriod: '2020-06' }, other, { ...other, id: 'W3' }],
      edges: [],
      citationEdges: [{ source: 'W2', target: 'W1' }, { source: 'W1', target: 'W3' }],
    },
  })
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('GET', '/projects/project/papers/local-id/citation-graph?similarity=true')
})

it('uploads a PDF as multipart and lists it without running analysis', async () => {
  const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
  const saved = { uploadId: 'upload', title: 'A paper', paperId: 'paper' }
  vi.mocked(apiRequest).mockResolvedValueOnce(saved).mockResolvedValueOnce([saved])
  expect(await uploadPaperPdf('p', file, 'A paper')).toEqual(saved)
  const [method, path, body] = vi.mocked(apiRequest).mock.calls[0]
  expect([method, path]).toEqual(['POST', '/projects/p/papers/pdf'])
  expect(body).toBeInstanceOf(FormData)
  expect((body as FormData).get('file')).toBe(file)
  expect((body as FormData).get('title')).toBe('A paper')
  expect(await listPaperPdfs('p')).toEqual([saved])
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'GET', '/projects/p/papers/pdf')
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

it('submits numbered query text to the shared literature-search endpoint', async () => {
  const query = 'Q1 "urban scene segmentation" Q2 "road scene parsing"'
  vi.mocked(apiRequest).mockClear().mockResolvedValueOnce({ id: 'multi' })
  expect(await searchOpenAlexPapers('project', query)).toEqual({ id: 'multi' })
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/project/literature-searches',
    expect.objectContaining({ query, provider: 'semanticscholar', perPage: 20 }), 450000)
})

it('discovers profile suggestions separately and starts the requested OpenAlex search', async () => {
  const suggestions = { searched: true, suggestions: [{ id: 'web', name: 'WebArena', paperQuery: 'web agents' }] }
  vi.mocked(apiRequest).mockResolvedValueOnce(suggestions).mockResolvedValueOnce({ id: 'run' })
  expect(await discoverBenchmarkSuggestions('project')).toEqual(suggestions)
  expect(await searchOpenAlexPapers('project', 'web agents', 'WebArena')).toEqual({ id: 'run' })
  expect(apiRequest).toHaveBeenNthCalledWith(1, 'POST', '/projects/project/benchmark-suggestions/discover', undefined, 110_000)
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'POST', '/projects/project/literature-searches',
    expect.objectContaining({ query: 'web agents', provider: 'openalex', benchmarkName: 'WebArena', perPage: 20 }))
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

it('routes replies to clarification when a draft journey was marked done early', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ displayText: 'Profile updated.' })
  const profileMeta = { version: 1, status: 'IN_PROGRESS', searchReady: false, canReview: false,
    canConfirm: false, blocking: ['MISSING:domain'], lastReviewedVersion: null }
  const reply = await askAgent({ ...bundle, profileMeta }, 'Computing education')
  expect(reply.message).toMatchObject({ clarification: true, text: 'Profile updated.' })
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('POST', '/projects/p/clarification/turns',
    expect.objectContaining({ text: 'Computing education' }))
})

it('starts the automatic search directly and uses its saved status after reload', async () => {
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, onEvent) => {
    onEvent({ type: 'progress', phase: 'model_fallback' })
    onEvent({ type: 'result', data: { id: 'search', status: 'COMPLETED' } })
  })
  const update = vi.fn()
  await expect(searchAfterClarification({ ...bundle, automaticSearchRequested: true }, update)).resolves.toMatchObject({ id: 'search' })
  expect(apiEventStream).toHaveBeenCalledExactlyOnceWith('/projects/p/literature-searches/automatic/stream', {}, expect.any(Function), 450000, true)
  expect(update).toHaveBeenCalledWith({ type: 'status', scope: 'workflow', text: 'Continuing with the fallback model…', fallback: true })
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (path === '/projects/p') return { id: 'p', title: 'Test', currentStage: 'LITERATURE_DISCOVERY',
      originalIdea: 'Idea', automaticSearchRequested: true, stages: [] }
    if (path.endsWith('/literature-searches')) return [
      { id: 'manual', status: 'RUNNING', afterClarification: false, createdAt: '2026-12-04' },
      { id: 'search', status: 'COMPLETED', afterClarification: true, createdAt: '2026-12-03' },
    ]
    if (path.endsWith('/papers') || path.endsWith('/directions') || path.endsWith('/gaps')) return []
    return null
  })
  expect(await getProject('p')).toMatchObject({ automaticSearchCompleted: true, messages: [] })
  expect(apiRequest.mock.calls.some(([, path]) => path.includes('/chat/'))).toBe(false)
})

it('uses the confirmed-profile search and links results when Papers was opened too early', async () => {
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'result', data: { results: [{ paper: { id: 'paper-1' } }] } })
  })
  vi.mocked(apiRequest).mockResolvedValueOnce({})
  const profileMeta = { version: 1, status: 'CLARIFIED', searchReady: true, canReview: true,
    canConfirm: true, blocking: [], lastReviewedVersion: 1 }
  await searchAfterClarification({ ...bundle, profileMeta }, vi.fn())
  expect(apiEventStream).toHaveBeenCalledExactlyOnceWith('/projects/p/literature-searches/stream', {}, expect.any(Function), 450000, true)
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('POST', '/projects/p/papers/paper-1')
})

it('analyses selected papers without writing a workspace report', async () => {
  const selected = { ...bundle, papers: [{ id: 'selected', selection: 'selected' }] } as ProjectBundle
  const update = vi.fn()
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'progress', paperId: 'selected', phase: 'resolve_source' })
    expect(update).toHaveBeenLastCalledWith({
      type: 'paper-analysis-status', projectId: 'p', paperId: 'selected', text: 'Locating the full text or abstract…',
    })
    emit({ type: 'progress', paperId: 'selected', phase: 'model_fallback' })
    expect(update).toHaveBeenLastCalledWith({
      type: 'paper-analysis-status', projectId: 'p', paperId: 'selected', fallback: true,
      text: 'Continuing with the fallback model…',
    })
    emit({ type: 'result', paperId: 'selected', data: { fields: {} } })
  }).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'progress', phase: 'write_key_findings' })
    emit({ type: 'progress', phase: 'repair_key_findings' })
    expect(update).toHaveBeenLastCalledWith({
      type: 'status', scope: 'workflow', text: 'Adding citations for papers missing from Key findings…',
    })
    emit({ type: 'result', data: { keyFindings: 'Summary' } })
  })
  expect(await askAgent(selected, 'Compare methods', undefined, update)).toMatchObject({ tab: 'matrix', reload: true })
  expect(apiEventStream).toHaveBeenCalledWith('/projects/p/paper-analyses/stream',
    { paperIds: ['selected'] }, expect.any(Function), 330000, true)
  expect(apiEventStream).toHaveBeenNthCalledWith(2, '/projects/p/matrix/key-findings/stream',
    {}, expect.any(Function), 330000, true)
  expect(apiRequest).not.toHaveBeenCalled()
})

it('streams up to ten analyses, preserves early results and handles legacy selections above ten', async () => {
  const ids = Array.from({ length: 11 }, (_, index) => `paper-${index + 1}`)
  const selected = { ...bundle, papers: ids.map((id) => ({ id, selection: 'selected' })) } as ProjectBundle
  const update = vi.fn()
  function saved(paperId: string) {
    return { type: 'result', paperId, data: {
      createdAt: 'saved', analysisScope: 'ABSTRACT',
      fields: { main_findings: { value: 'Saved finding', reported: true, evidence: [{ id: paperId, text: 'Source quote' }] } },
    } }
  }
  let finishFirstBatch!: () => void
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, emit) => {
    emit(saved('paper-2'))
    await new Promise<void>((resolve) => { finishFirstBatch = resolve })
    emit({ type: 'error', paperId: 'paper-1', status: 502, message: 'Analysis failed' })
    for (const id of ids.slice(2, 10)) emit(saved(id))
  }).mockImplementationOnce(async (_path, _body, emit) => {
    emit(saved('paper-11'))
  }).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'result', data: { keyFindings: 'Summary' } })
  })
  const run = askAgent(selected, 'Compare methods', undefined, update)
  expect(apiEventStream).toHaveBeenCalledExactlyOnceWith('/projects/p/paper-analyses/stream',
    { paperIds: ids.slice(0, 10) }, expect.any(Function), 330000, true)
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    type: 'paper-analysis-saved', analysis: expect.objectContaining({ paperId: 'paper-2' }),
    evidence: [expect.objectContaining({ id: 'paper-2', quote: 'Source quote' })],
  }))
  expect(apiRequest).not.toHaveBeenCalled()
  finishFirstBatch()
  expect((await run).message.text).toContain('Analysed 10 papers')
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    type: 'paper-analysis-status', paperId: 'paper-1', text: expect.stringContaining('Analysis failed'),
  }))
  expect(apiEventStream).toHaveBeenNthCalledWith(2, '/projects/p/paper-analyses/stream',
    { paperIds: ['paper-11'] }, expect.any(Function), 330000, true)
  expect(apiEventStream).toHaveBeenNthCalledWith(3, '/projects/p/matrix/key-findings/stream',
    {}, expect.any(Function), 330000, true)
  expect(apiRequest).not.toHaveBeenCalled()
})

it('shows discovery milestones without retrying an interrupted mutation', async () => {
  const update = vi.fn()
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'progress', phase: 'compare_candidates' })
  })
  const result = await askAgent({ ...bundle, analyses: [{ paperId: 'p1' }] } as ProjectBundle,
    'Show research gaps', undefined, update)
  expect(update).toHaveBeenLastCalledWith({ type: 'status', scope: 'workflow', text: 'Checking candidates against all compared papers…' })
  expect(result.message.text).toContain('Reload the project')
  expect(apiEventStream).toHaveBeenCalledTimes(1)
  expect(apiRequest).not.toHaveBeenCalled()
})

it('shows evidence search progress before receiving the saved verification report', async () => {
  const update = vi.fn()
  vi.mocked(apiRequest).mockResolvedValueOnce([{ id: 'g1' }])
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, emit) => {
    emit({ type: 'progress', phase: 'searching' })
    expect(update).toHaveBeenLastCalledWith({ type: 'status', scope: 'workflow', text: 'Searching for relevant papers…' })
    emit({ type: 'progress', phase: 'confirm_counterexample' })
    expect(update).toHaveBeenLastCalledWith({
      type: 'status', scope: 'workflow', text: 'Checking whether a paper directly contradicts the gap…',
    })
    emit({ type: 'progress', phase: 'model_fallback' })
    expect(update).toHaveBeenLastCalledWith({
      type: 'status', scope: 'workflow', fallback: true,
      text: 'Continuing with the fallback model…',
    })
    emit({ type: 'result', data: { gapId: 'g1', gapTitle: 'Gap', status: 'NEEDS_REVIEW',
      knownLimitations: [], papers: [], directions: [] } })
  })
  expect((await askAgent(bundle, 'Verify this gap', 'g1', update)).message.text).toContain('No papers were found')
  expect(apiEventStream).toHaveBeenCalledWith('/projects/p/gaps/g1/verification/stream', {}, expect.any(Function), 330000, true)
})

it('does not count an earlier selected M6 direction as a new proposal', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce([{ id: 'g1' }])
    .mockResolvedValueOnce({ gapId: 'g1', gapTitle: 'Gap', status: 'NEEDS_REVIEW', knownLimitations: [], papers: [],
      directions: [{ id: 'd1', title: 'Prior M6 direction', selection: 'SELECTED', verificationProposal: true }] })

  const reply = await askAgent(bundle, 'Verify this gap', 'g1')

  expect(reply.message.text).toContain('No research directions were proposed from this result.')
  expect(apiRequest).toHaveBeenCalledTimes(2)
})

it('reports a real search in Vietnamese without an extra model request, even during clarification', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ results: [{ paper: { id: 'new' } }] }).mockResolvedValueOnce(undefined)
  const pending = { ...bundle, project: { ...bundle.project, stages: [{ id: 'clarify', status: 'in_progress' }] } } as ProjectBundle
  const result = await askAgent(pending, 'Tìm bài báo')
  expect(result).toMatchObject({ tab: 'papers', reload: true })
  expect(result.message.text).toContain('1 new paper was added')
  expect(result.message.text).toContain('Sleep and memory')
  expect(apiRequest).toHaveBeenCalledTimes(2)
  expect(apiRequest).toHaveBeenNthCalledWith(1, 'POST', '/projects/p/literature-searches', { query: 'Sleep and memory' }, undefined)
  expect(apiRequest).toHaveBeenNthCalledWith(2, 'POST', '/projects/p/papers/new')
})

it('reports empty searches and search failures in Vietnamese', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ results: [] })
  expect((await askAgent(bundle, 'Tìm bài báo')).message.text).toContain('Semantic Scholar returned 0 papers')
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('source unavailable'))
  expect((await askAgent(bundle, 'Tìm bài báo')).message.text).toContain('The literature search did not succeed')
})

it('keeps the clarification response unchanged', async () => {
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
  expect((await askAgent(pending, '/papers with some extra text', undefined, update)).message).toMatchObject({
    text: 'Câu đã lưu', options: ['Gợi ý'],
  })
  expect(update.mock.calls.flat().map(({ type }) => type)).toEqual(['status', 'status', 'text', 'reset'])
  expect(update).toHaveBeenCalledWith({ type: 'status', scope: 'clarification', text: 'Đang soạn…' })
  expect(apiRequest).not.toHaveBeenCalled()
  expect(apiEventStream).toHaveBeenCalledWith('/projects/p/clarification/turns/stream',
    expect.objectContaining({ text: '/papers with some extra text' }), expect.any(Function), expect.any(Number))
})

it('sends the keyword regeneration command understood by local M2', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ displayText: 'Keywords updated' })
  await askAgent(bundle, 'Regenerate search keywords')
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/p/clarification/turns',
    expect.objectContaining({ text: 'Tạo lại từ khóa tìm kiếm' }))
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
