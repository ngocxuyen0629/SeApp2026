// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Gap, ProjectBundle, ProjectSummary, StageState } from '../src/types'
import { papers as samplePapers } from '../src/api/mock-data'

const client = vi.hoisted(() => ({
  listProjects: vi.fn(), getProject: vi.fn(), askAgent: vi.fn(), patchPaper: vi.fn(),
  advanceStage: vi.fn(), reviewGap: vi.fn(), selectDirection: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(),
  confirmProfile: vi.fn(), searchAfterClarification: vi.fn(), verifyEvidence: vi.fn(), saveNote: vi.fn(), removePaper: vi.fn(), renameProject: vi.fn(), deleteProject: vi.fn(),
  createProject: vi.fn(), describeError: (e: unknown) => (e instanceof Error ? e.message : 'failed'),
  listSearches: vi.fn(), getSearchStage: vi.fn(), linkSearchPaper: vi.fn(), listAgentRuns: vi.fn(), getAgentSteps: vi.fn(),
  getBenchmarkSuggestions: vi.fn(), discoverBenchmarkSuggestions: vi.fn(), searchOpenAlexPapers: vi.fn(),
  listPaperPdfs: vi.fn(), uploadPaperPdf: vi.fn(), getPaperPdfFile: vi.fn(), getSearchBenchmarkEvidence: vi.fn(),
}))
vi.mock('../src/api/client', async (importOriginal) => ({
  ...client,
  toSearchPaper: (await importOriginal<typeof import('../src/api/client')>()).toSearchPaper,
}))
vi.mock('../src/store/auth', () => ({ useAuth: () => ({ user: { name: 'Bob Tran', email: 'bob@x.dev' }, signOut: vi.fn() }) }))

import { Workspace } from '../src/components/layout/Workspace'
import { HomePage } from '../src/features/workspace/HomePage'
import { ProjectPage } from '../src/features/workspace/ProjectPage'

const stages = (done: number): StageState[] => [
  { id: 'idea', status: 'completed' },
  ...(['clarify', 'literature', 'understand', 'gaps', 'validate', 'direction'] as const).map((id, i) => ({ id, status: (i < done ? 'completed' : i === done ? 'in_progress' : 'not_started') as StageState['status'] })),
]
const summary = (id: string, title: string, done = 1): ProjectSummary => ({
  id, title, originalIdea: `${title} idea`, domain: '', currentStage: 'literature', updatedAt: '2026-11-04T10:00:00Z', paperCount: 2, gapCount: 1, stages: stages(done),
})
const gap = (id: string, title: string): Gap => ({
  id, title, description: '', type: 'Context', status: 'candidate', reasoning: '', links: [], relatedPaperIds: [], checks: [], counterSearches: [],
  knownLimitations: [], questions: [], iterations: { used: 1, max: 1 }, updatedAt: 't',
})
const bundleOf = (p: ProjectSummary): ProjectBundle => ({
  project: p, profile: [], profileMeta: null, clarification: null, journey: null, messages: [], papers: [], analyses: [], evidence: [],
  gaps: [gap('g1', 'No long-term data'), gap('g2', 'Missing populations')], directions: [], history: [],
  searchScope: { sources: [], queries: [], ranAt: '', totalRetrieved: 0 },
})

const P1 = summary('p1', 'Sleep and memory')
const P2 = summary('p2', 'AI tutoring', 2)

async function openTool(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Open ${name}` }))
}

function app(path: string, state?: object) {
  return render(
    <MemoryRouter initialEntries={[state ? { pathname: path, state } : path]}>
      <Routes>
        <Route element={<Workspace />}>
          <Route path="projects" element={<HomePage />} />
          <Route path="projects/:projectId" element={<ProjectPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  client.askAgent.mockReset()
  client.createProject.mockReset()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
  Element.prototype.scrollIntoView = () => undefined
  client.listProjects.mockResolvedValue([P1, P2])
  client.listSearches.mockResolvedValue([])
  client.getBenchmarkSuggestions.mockReset().mockResolvedValue({ searched: true, suggestions: [] })
  client.discoverBenchmarkSuggestions.mockReset()
  client.patchPaper.mockReset()
  client.searchOpenAlexPapers.mockReset()
  client.listPaperPdfs.mockReset().mockResolvedValue([])
  client.uploadPaperPdf.mockReset()
  client.getSearchBenchmarkEvidence.mockResolvedValue([])
  client.listAgentRuns.mockResolvedValue([])
  client.getProject.mockImplementation(async (id: string) => bundleOf(id === 'p2' ? P2 : P1))
})

it.each([true, false])('starts with the M2 results (flagged: %s) before a new OpenAlex search', async (afterClarification) => {
  const saved = samplePapers[0]
  const initialOnly = samplePapers[1]
  const project = { ...bundleOf(P1), papers: [saved, initialOnly] }
  const initial = { id: 'initial', query: 'M2 profile query', provider: 'semanticscholar',
    status: 'COMPLETED', resultCount: 2, createdAt: '2026-12-03T11:00:00Z', afterClarification }
  const earlier = { id: 'later-than-m2', query: 'A later query', provider: 'openalex',
    status: 'COMPLETED', resultCount: 0, createdAt: '2026-12-03T11:30:00Z' }
  client.listSearches.mockResolvedValue([earlier, initial])
  client.getProject.mockResolvedValue(project)
  client.searchOpenAlexPapers.mockImplementationOnce(async () => {
    client.listSearches.mockResolvedValue([{
      id: 'typed-search', query: 'BERT', provider: 'openalex', status: 'COMPLETED', resultCount: 1,
      createdAt: '2026-12-03T12:00:00Z',
    }, earlier, initial])
    return { id: 'typed-search' }
  })
  const initialPaper = { id: saved.id, title: saved.title, authors: [] }
  client.getSearchStage.mockImplementation(async (id: string) => ({ papers: id === 'initial' ? [
    initialPaper, { id: initialOnly.id, title: initialOnly.title, authors: [] },
  ] : [
    { ...initialPaper, id: 'same-paper-different-source' },
    { id: 'bert', title: 'BERT pre-training', authors: [] },
    { id: 'bert-preprint', title: 'BERT pre-training', authors: [] },
  ] }))
  app('/projects/p1?tab=papers')
  const query = await screen.findByRole('searchbox', { name: 'Search papers' })
  const list = () => within(screen.getByRole('list', { name: 'Papers' }))
  const results = within(await screen.findByRole('region', { name: 'Papers and search history' }))
  expect(await results.findByRole('heading', { name: initialOnly.title })).toBeVisible()
  await waitFor(() => expect(client.getSearchStage).toHaveBeenCalledExactlyOnceWith('initial', 'RANKED'))
  expect(query).toHaveValue(initial.query)
  expect(client.searchOpenAlexPapers).not.toHaveBeenCalled()
  await userEvent.clear(query)
  expect(query).toHaveValue('')
  await userEvent.type(query, 'BERT')
  expect(client.searchOpenAlexPapers).not.toHaveBeenCalled()
  expect(list().getByText(saved.title)).toBeVisible()
  await userEvent.keyboard('{Enter}')
  expect(client.searchOpenAlexPapers).toHaveBeenCalledExactlyOnceWith('p1', 'BERT', undefined)
  expect(await screen.findByText('BERT pre-training')).toBeVisible()
  expect(list().getByText('BERT pre-training')).toBeVisible()
  expect(list().getAllByText(saved.title)).toHaveLength(1)
  expect(list().queryByText(initialOnly.title)).not.toBeInTheDocument()
  client.linkSearchPaper.mockResolvedValueOnce(undefined)
  client.patchPaper.mockImplementationOnce(async () => {
    client.getProject.mockResolvedValue({ ...project, papers: [
      ...project.papers, { ...saved, id: 'bert', title: 'BERT pre-training', selection: 'selected' },
    ] })
  })
  await userEvent.click(list().getByRole('button', { name: 'Add BERT pre-training to comparison' }))
  const card = within(list().getByText('BERT pre-training').closest('li')!)
  expect(await card.findByRole('button', { name: 'In comparison' })).toBeVisible()
  expect(client.linkSearchPaper).toHaveBeenCalledWith('p1', 'bert')
  expect(client.patchPaper).toHaveBeenCalledWith('p1', 'bert', { selection: 'selected' })
  expect(list().getAllByText('BERT pre-training')).toHaveLength(1)
  await userEvent.click(screen.getByText(/Earlier searches/))
  await userEvent.click(screen.getByRole('button', { name: 'View search: M2 profile query' }))
  expect(query).toHaveValue(initial.query)
  expect(await screen.findByRole('heading', { name: initialOnly.title })).toBeVisible()
  expect(list().queryByText('BERT pre-training')).not.toBeInTheDocument()
  expect(client.searchOpenAlexPapers).toHaveBeenCalledTimes(1)
})

it('stores a PDF without starting an analysis', async () => {
  const saved = { uploadId: 'upload-1', paperId: 'paper-1', title: 'A Math Paper' }
  client.uploadPaperPdf.mockResolvedValueOnce(saved)
  app('/projects/p1?tab=papers')
  const upload = await screen.findByRole('button', { name: 'Upload PDF' })
  await userEvent.click(upload)
  expect(client.uploadPaperPdf).not.toHaveBeenCalled()
  const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
  const input = screen.getByLabelText('PDF file')
  await userEvent.upload(input, file)
  await userEvent.click(await screen.findByText('Saved PDFs · 1'))
  expect(await screen.findByRole('button', { name: 'Download A Math Paper' })).toBeVisible()
  expect(client.uploadPaperPdf).toHaveBeenCalledExactlyOnceWith('p1', file)
  expect(client.askAgent).not.toHaveBeenCalled()
})

describe('workspace frame', () => {
  it('shows a retryable banner when projects fail to load instead of pretending the list is empty', async () => {
    client.listProjects.mockRejectedValueOnce(new Error('network down'))
    app('/projects')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/couldn't load your projects/i)
    expect(screen.getByText('Projects could not be loaded.')).toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(await screen.findByRole('link', { name: 'Research matrix' })).toBeInTheDocument()
  })

  it('switches between saved paper stages and adds a paper from the screened list', async () => {
    const rows = {
      RANKED: [{ id: 'top', title: 'Ranked paper', authors: [] }],
      VERIFIED: [{ id: 'verified', title: 'Verified paper', authors: [], fullTextSource: 'abstract_only' }],
      SCREENED: [{ id: 'screened', title: 'Screened candidate', authors: [], fullTextSource: 'unavailable' }],
    }
    client.listSearches.mockResolvedValue([{ id: 's1', query: 'word problems', provider: 'semanticscholar',
      status: 'COMPLETED', benchmarkSearch: true, resultCount: 1, createdAt: '2026-11-28T00:00:00Z' }])
    client.getSearchStage.mockImplementation(async (_id: string, view: keyof typeof rows) => ({ papers: rows[view] }))
    client.linkSearchPaper.mockResolvedValue(undefined)
    app('/projects/p1')
    await openTool('Papers')

    const stages = within(await screen.findByRole('region', { name: 'Search results by stage' }))
    expect(await stages.findByText('Ranked paper')).toBeVisible()
    expect(stages.queryByText('Abstract only')).not.toBeInTheDocument()
    await userEvent.click(stages.getByRole('button', { name: 'Verified' }))
    expect(await stages.findByText('Verified paper')).toBeVisible()
    expect(stages.getByText('Abstract only')).toBeVisible()
    await userEvent.click(stages.getByRole('button', { name: 'Screened' }))
    expect(await stages.findByText('Screened candidate')).toBeVisible()
    expect(stages.getByText('Full text unavailable')).toBeVisible()
    await userEvent.click(stages.getByRole('button', { name: 'Add Screened candidate to comparison' }))
    expect(client.getSearchStage.mock.calls).toEqual([['s1', 'RANKED'], ['s1', 'VERIFIED'], ['s1', 'SCREENED']])
    expect(client.linkSearchPaper).toHaveBeenCalledWith('p1', 'screened')
  })

  it('keeps Papers visible while scores arrive in a running search', async () => {
    client.listSearches.mockResolvedValue([{ id: 'live', query: 'Cedar QA', provider: 'semanticscholar',
      status: 'RUNNING', benchmarkSearch: true, resultCount: 1, createdAt: '2026-12-02T00:00:00Z' }])
    const papers = [{ id: 'cedar', title: 'Cedar paper', authors: [] }]
    client.getSearchStage.mockResolvedValueOnce({ papers, benchmarkBaselines: [] })
      .mockResolvedValue({ papers, benchmarkBaselines: [{
        benchmark: 'CedarQA', task: 'QA', results: [{ paper_title: 'Cedar paper', model: 'Cedar 7B',
          score: '81.5', unit: '%', metric: 'Accuracy', split: 'test', protocol: 'Standard' }],
      }] })
    app('/projects/p1')
    await openTool('Papers')
    const stages = within(await screen.findByRole('region', { name: 'Search results by stage' }))
    expect(await stages.findByText('Cedar paper')).toBeVisible()
    expect(stages.getByText('Looking for published benchmark scores…')).toBeVisible()
    expect(await stages.findByText('Cedar 7B', {}, { timeout: 4500 })).toBeVisible()
    expect(stages.getByText('Checking for more scores…')).toBeVisible()
  }, 8000)

  it('compares the older selected search and selected benchmark rather than the newest search', async () => {
    const shared = { provider: 'semanticscholar', status: 'COMPLETED', benchmarkSearch: true, resultCount: 0 }
    client.listSearches.mockResolvedValue([
      { ...shared, id: 'gsm', query: 'GSM8K', benchmarks: ['GSM8K'], createdAt: '2026-11-29T00:00:00Z' },
      { ...shared, id: 'city', query: 'Cityscapes', benchmarks: ['BDD100K', 'Cityscapes'], createdAt: '2026-11-28T00:00:00Z' },
    ])
    client.getSearchStage.mockResolvedValue({ papers: [] })
    client.askAgent.mockResolvedValueOnce({ message: { id: 'city-report', role: 'agent', text: 'Cityscapes report', resultTab: 'matrix' } })
    app('/projects/p1')
    await openTool('Papers')
    await userEvent.click(await screen.findByText(/Earlier searches/))
    await userEvent.click(screen.getByRole('button', { name: 'View search: Cityscapes' }))
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Choose benchmark to compare' }), 'Cityscapes')
    await userEvent.click(screen.getByRole('button', { name: 'Compare benchmark' }))

    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'Compare methods',
      undefined, expect.any(Function), undefined, undefined, { searchId: 'city', benchmark: 'Cityscapes' })
    expect(await screen.findByText('Cityscapes report')).toBeVisible()
  })

  it('compares source-backed baselines by setup and preserves the historical score chart', async () => {
    const shared = { provider: 'semanticscholar', status: 'COMPLETED', benchmarkSearch: true, resultCount: 0 }
    client.listSearches.mockResolvedValue([
      { ...shared, id: 'new', query: 'Baseline search', createdAt: '2026-11-30T00:00:00Z' },
      { ...shared, id: 'empty', query: 'Empty baseline search', createdAt: '2026-11-29T00:00:00Z' },
      { ...shared, id: 'old', query: 'Historical search', benchmarks: ['GSM8K'], createdAt: '2026-11-28T00:00:00Z' },
    ])
    const result = { paper_title: 'Table source paper', model: 'Atlas 7B', metric: 'accuracy', split: 'test',
      protocol: 'zero-shot CoT', unit: '%', score: '88.2', source_url: 'https://example.org/atlas.pdf',
      page: 7, table: 'Table 2', quote: 'Atlas 7B produces 88.2 accuracy.',
      protocol_source_urls: ['https://example.org/atlas.pdf#page=3'] }
    client.getSearchBenchmarkEvidence.mockImplementation(async (id: string) => id === 'old' ? [{
      benchmark: 'GSM8K', results: [{ ...result, model: 'Historical model', direction: 'higher' }],
    }] : [])
    client.getSearchStage.mockImplementation(async (id: string, view: string) => ({
      papers: view === 'VERIFIED' ? [{ id: 'p-atlas', title: 'Verified Atlas paper', authors: [] }] : [],
      benchmarkBaselines: id === 'old' ? undefined : id === 'empty' ? [] : [
        { benchmark: 'GSM8K', task: 'Math reasoning', results: [result,
          { ...result, model: 'Cedar 7B', score: '86.0', quote: 'Cedar 7B produces 86.0 accuracy.', source_url: 'https://example.org/cedar#table-2' },
          { ...result, model: 'Validation model', split: 'validation' },
          { ...result, model: 'Tool model', protocol: 'tool reasoning' },
          { ...result, model: 'Count model', unit: 'number', source_url: 'javascript:alert(1)' },
        ] },
        { benchmark: 'GSM8K', task: 'Multilingual reasoning', results: [
          { ...result, model: 'Willow 7B', score: '82.4' },
        ] },
        { benchmark: 'Alternate', task: 'Math reasoning', results: [] },
      ],
    }))
    app('/projects/p1')
    await openTool('Papers')

    const baseline = within(await screen.findByRole('region', { name: 'Baseline comparison' }))
    const math = within(baseline.getByRole('region', { name: 'Math reasoning' }))
    const multilingual = within(baseline.getByRole('region', { name: 'Multilingual reasoning' }))
    const setup = math.getByRole('table', { name: 'accuracy · test · % · zero-shot CoT' })
    expect(setup).toHaveTextContent('Atlas 7B')
    expect(setup).toHaveTextContent('86.0%')
    expect(setup).not.toHaveTextContent('Validation model')
    expect(setup).not.toHaveTextContent('Tool model')
    expect(setup).not.toHaveTextContent('Count model')
    expect(setup).not.toHaveTextContent('Willow 7B')
    expect(math.getAllByRole('table')).toHaveLength(4)
    expect(multilingual.getByRole('table', { name: 'accuracy · test · % · zero-shot CoT' })).toHaveTextContent('Willow 7B')
    expect(within(setup).getByRole('link', { name: /Open result source for Atlas 7B/ }))
      .toHaveAttribute('href', 'https://example.org/atlas.pdf#page=7')
    expect(within(setup).getByRole('link', { name: /Open result source for Cedar 7B/ }))
      .toHaveAttribute('href', 'https://example.org/cedar#table-2')
    expect(baseline.queryByRole('link', { name: /Open result source for Count model/ })).not.toBeInTheDocument()
    const disclosure = within(setup).getByText('Evidence for Atlas 7B')
    const details = disclosure.closest('details')!
    await userEvent.click(disclosure)
    expect(details).toHaveAttribute('open')
    expect(within(details).getByText('Atlas 7B produces 88.2 accuracy.')).toBeVisible()
    expect(within(details).getByRole('link', { name: 'Protocol source 1' }))
      .toHaveAttribute('href', 'https://example.org/atlas.pdf#page=3')

    await userEvent.click(screen.getByRole('button', { name: 'Verified' }))
    expect(await screen.findByText('Verified Atlas paper')).toBeVisible()
    expect(within(details).getByText('Atlas 7B produces 88.2 accuracy.')).toBeVisible()
    expect(multilingual.getByText('Willow 7B')).toBeVisible()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Choose benchmark to compare' }), 'Alternate')
    expect(await screen.findByText('No source-backed baseline measurements were saved for Alternate.')).toBeVisible()
    await userEvent.click(screen.getByText(/Earlier searches/))
    await userEvent.click(screen.getByRole('button', { name: 'View search: Empty baseline search' }))
    expect(await screen.findByText('No source-backed baseline measurements were saved for this search.')).toBeVisible()
    await userEvent.click(screen.getByText(/Earlier searches/))
    await userEvent.click(screen.getByRole('button', { name: 'View search: Historical search' }))
    const chart = await screen.findByRole('list', { name: 'Score chart' })
    expect(within(chart).getByText('Historical model')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Baseline comparison' })).not.toBeInTheDocument()
  })

  it('opens Papers after confirmation and prefills a benchmark without starting a search', async () => {
    const before = bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) })
    before.profileMeta = { version: 3, canConfirm: true, status: 'IN_PROGRESS', blocking: [] } as ProjectBundle['profileMeta']
    before.profile = [{ key: 'topic', label: 'Topic', value: 'Sleep and memory', status: 'confirmed' }] as ProjectBundle['profile']
    const after = { ...before, project: P1, automaticSearchRequested: true,
      profileMeta: { ...before.profileMeta!, status: 'CLARIFIED' as const } }
    const suggestion = { id: 's1', name: 'Benchmark A', originalPaperUrl: 'https://example.org/paper', reason: 'Matches the task and metric.', added: false }
    const other = { ...suggestion, id: 's2', name: 'Benchmark B' }
    const unsafe = { ...suggestion, id: 's3', name: 'Unsafe row', originalPaperUrl: 'javascript:alert(1)' }
    client.getProject.mockResolvedValue(before)
    client.confirmProfile.mockImplementationOnce(async () => { client.getProject.mockResolvedValue(after) })
    client.getBenchmarkSuggestions.mockResolvedValue({ searched: false, suggestions: [] })
    client.searchAfterClarification.mockResolvedValue({ id: 'm3-report', role: 'agent', text: 'Semantic Scholar papers.', automaticPaperReport: true })
    client.discoverBenchmarkSuggestions.mockRejectedValueOnce(new Error('Tavily unavailable'))
      .mockResolvedValueOnce({ searched: true, suggestions: [suggestion, other, unsafe] })
    app('/projects/p1?tab=profile')
    await userEvent.click(await screen.findByRole('button', { name: 'Xác nhận hồ sơ' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Benchmark suggestions' }))
    const suggestions = within(await screen.findByRole('region', { name: 'Suggested benchmarks' }))
    expect(client.confirmProfile).toHaveBeenCalledExactlyOnceWith('p1', 3, true)
    expect(client.discoverBenchmarkSuggestions).not.toHaveBeenCalled()
    await userEvent.click(await suggestions.findByRole('button', { name: 'Find benchmarks' }))
    expect(await suggestions.findByRole('alert')).toHaveTextContent('Tavily unavailable')
    expect(client.confirmProfile.mock.invocationCallOrder[0]).toBeLessThan(client.discoverBenchmarkSuggestions.mock.invocationCallOrder[0])
    await userEvent.click(suggestions.getByRole('button', { name: 'Find benchmarks' }))
    expect(await suggestions.findByRole('link', { name: 'Source for Benchmark A' })).toHaveAttribute('href', suggestion.originalPaperUrl)
    expect(suggestions.queryByText(unsafe.name)).not.toBeInTheDocument()
    expect(client.discoverBenchmarkSuggestions).toHaveBeenCalledTimes(2)
    await userEvent.click(suggestions.getByRole('button', { name: 'Use query for Benchmark A' }))
    expect(screen.getByRole('searchbox', { name: 'Search papers' })).toHaveValue('Benchmark A')
    expect(client.searchOpenAlexPapers).not.toHaveBeenCalled()
    expect(client.confirmProfile).toHaveBeenCalledTimes(1)
    expect(client.searchAfterClarification).toHaveBeenCalledTimes(1)
    expect(client.askAgent).not.toHaveBeenCalled()
  }, 10000)

  it('reads saved benchmark suggestions on reload and never rediscovers them in Strict Mode', async () => {
    client.getProject.mockResolvedValue({ ...bundleOf(P1), profileMeta: {
      version: 3, canConfirm: false, status: 'CLARIFIED', blocking: [],
    } as ProjectBundle['profileMeta'] })
    client.getBenchmarkSuggestions.mockResolvedValue({ searched: true, suggestions: [
      { id: 'saved', name: 'Saved benchmark', originalPaperUrl: 'https://example.org/saved', added: true },
    ] })
    render(<StrictMode><MemoryRouter initialEntries={['/projects/p1?tab=papers']}>
      <Routes><Route path="/projects/:projectId" element={<ProjectPage />} /></Routes>
    </MemoryRouter></StrictMode>)
    await userEvent.click(await screen.findByRole('button', { name: 'Benchmark suggestions' }))
    const suggestions = within(await screen.findByRole('region', { name: 'Suggested benchmarks' }))
    expect(await suggestions.findByRole('button', { name: 'Use query for Saved benchmark' })).toBeEnabled()
    expect(client.getBenchmarkSuggestions).toHaveBeenCalledExactlyOnceWith('p1')
    expect(client.discoverBenchmarkSuggestions).not.toHaveBeenCalled()
  })

  it('opens Papers when the user confirms the profile in chat', async () => {
    const before = { ...bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }), profileMeta: {
      version: 3, canConfirm: true, status: 'IN_PROGRESS', blocking: [],
    } as ProjectBundle['profileMeta'] }
    client.getProject.mockResolvedValue(before)
    client.askAgent.mockImplementationOnce(async () => {
      client.getProject.mockResolvedValue({ ...before, project: P1, profileMeta: { ...before.profileMeta, status: 'CLARIFIED' } })
      return { message: { id: 'confirmed', role: 'agent', text: 'Đã xác nhận.' }, reload: true }
    })
    client.getBenchmarkSuggestions.mockResolvedValue({ searched: false, suggestions: [] })
    client.discoverBenchmarkSuggestions.mockResolvedValue({ searched: true, suggestions: [] })
    app('/projects/p1')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'Xác nhận')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    await userEvent.click(await screen.findByRole('button', { name: 'Benchmark suggestions' }))
    const suggestions = within(await screen.findByRole('region', { name: 'Suggested benchmarks' }))
    expect(client.discoverBenchmarkSuggestions).not.toHaveBeenCalled()
    await userEvent.click(await suggestions.findByRole('button', { name: 'Find benchmarks' }))
    expect(await suggestions.findByText('No matching benchmarks found.')).toBeVisible()
    expect(client.discoverBenchmarkSuggestions).toHaveBeenCalledExactlyOnceWith('p1')
    expect(client.searchAfterClarification).not.toHaveBeenCalled()

    client.getBenchmarkSuggestions.mockResolvedValue({ searched: true, suggestions: [] })
    client.discoverBenchmarkSuggestions.mockResolvedValue({ searched: true, suggestions: [{
      id: 'task-match', name: 'Task match', originalPaperUrl: 'https://example.org/original',
      reason: 'Khớp với bài toán.', dataVerified: true, metricVerified: false, added: false,
      paperQuery: '"Task match"~14~"evaluate" cites:W123',
    }] })
    await userEvent.click(suggestions.getByRole('button', { name: 'Search again' }))
    expect(await suggestions.findByRole('link', { name: 'Source for Task match' })).toBeVisible()
    expect(suggestions.getByRole('button', { name: 'Use query for Task match' })).toBeEnabled()
    expect(client.discoverBenchmarkSuggestions).toHaveBeenCalledTimes(2)
    const run = { id: 'benchmark-run', query: '"Task match"~14~"evaluate" cites:W123', provider: 'openalex',
      status: 'COMPLETED', resultCount: 0, createdAt: '2026-12-03T12:00:00Z' }
    client.getSearchStage.mockResolvedValue({ papers: [] })
    client.listSearches.mockResolvedValue([run])
    client.searchOpenAlexPapers.mockResolvedValueOnce({ id: 'benchmark-run', resultCount: 0 })
    await userEvent.click(suggestions.getByRole('button', { name: 'Use query for Task match' }))
    const query = screen.getByRole('searchbox', { name: 'Search papers' })
    expect(query).toHaveValue(run.query)
    expect(query).toHaveFocus()
    expect(client.searchOpenAlexPapers).not.toHaveBeenCalled()
    await userEvent.type(query, ' AND agents')
    await userEvent.keyboard('{Enter}')
    expect(client.searchOpenAlexPapers).toHaveBeenCalledExactlyOnceWith('p1', `${run.query} AND agents`, 'Task match')
    expect(await screen.findByRole('heading', { name: 'Search results' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Search results', exact: true })).toHaveFocus()
  }, 12000)

  it('restores a pending automatic search after reload without running it again', async () => {
    client.getProject.mockResolvedValue({ ...bundleOf(P1), automaticSearchRequested: true })
    app('/projects/p1')
    expect(await screen.findByRole('button', { name: 'Retry paper search' }, { timeout: 5000 })).toBeVisible()
    expect(client.searchAfterClarification).not.toHaveBeenCalled()
    expect(client.confirmProfile).not.toHaveBeenCalled()
  }, 10000)

  it('resumes the idea saved before sign-in and creates only one project', async () => {
    const idea = 'Feedback for debugging Python'
    sessionStorage.setItem('seapp.start-idea', idea)
    const project = { ...P1, originalIdea: idea, currentStage: 'clarify' as const, stages: stages(0) }
    client.createProject.mockResolvedValueOnce(project)
    client.getProject.mockResolvedValue(bundleOf(project))
    client.askAgent.mockResolvedValueOnce({ message: { id: 'a', role: 'agent', text: 'Bạn muốn đo kết quả nào?' } })
    app('/projects?start=idea')
    await waitFor(() => expect(client.askAgent).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Bạn muốn đo kết quả nào?', undefined, { timeout: 5000 })).toBeVisible()
    expect(client.createProject).toHaveBeenCalledExactlyOnceWith(idea, true)
    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(expect.anything(), idea, undefined, expect.any(Function), true, undefined, undefined)
    expect(sessionStorage.getItem('seapp.start-idea')).toBeNull()
  }, 10000)

  it('lets the user retry a failed first turn in the same project', async () => {
    client.getProject.mockResolvedValue(bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }))
    client.askAgent.mockRejectedValueOnce(new Error('Lượt đầu bị gián đoạn'))
      .mockResolvedValueOnce({ message: { id: 'a', role: 'agent', text: 'Bạn muốn đo kết quả nào?' } })
    app('/projects/p1', { startClarification: true })
    expect(await screen.findByRole('alert')).toHaveTextContent('Lượt đầu bị gián đoạn')
    await userEvent.click(await screen.findByRole('button', { name: 'Thử lại lượt đầu' }, { timeout: 5000 }))
    expect(await screen.findByText('Bạn muốn đo kết quả nào?', undefined, { timeout: 5000 })).toBeVisible()
    expect(client.askAgent).toHaveBeenCalledTimes(2)
    expect(client.createProject).not.toHaveBeenCalled()
  }, 10000)

  it('opens the new project chat and streams the initial idea exactly once', async () => {
    client.getProject.mockResolvedValue(bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }))
    client.askAgent.mockImplementationOnce((_bundle, _text, _gap, update) => {
      update({ type: 'status', text: 'Đang soạn…' })
      update({ type: 'text', delta: 'Câu hỏi nháp' })
      return new Promise(() => {})
    })
    app('/projects/p1', { startClarification: true })
    expect(await screen.findByText('Câu hỏi nháp', undefined, { timeout: 5000 })).toBeVisible()
    expect(screen.getByText('Bản nháp đang viết')).toBeVisible()
    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(expect.anything(), P1.originalIdea, undefined, expect.any(Function), true, undefined, undefined)
  })

  it('shows the breadcrumb down to the open project and a search box', async () => {
    app('/projects/p1')
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    await waitFor(() => expect(within(crumbs).getByText('Sleep and memory')).toHaveAttribute('aria-current', 'page'))
    expect(within(crumbs).getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects')
    expect(screen.getByLabelText('Search projects')).toBeInTheDocument()
  })

  it('on the dashboard the breadcrumb ends at Projects', async () => {
    app('/projects')
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumbs).getByText('Projects')).toHaveAttribute('aria-current', 'page')
  })

  it('narrows the sidebar list and the dashboard to what is typed, and counts the matches', async () => {
    app('/projects')
    const sidebar = await screen.findByRole('navigation', { name: 'Your projects' })
    await waitFor(() => expect(within(sidebar).getAllByRole('link')).toHaveLength(2))
    await userEvent.type(screen.getByLabelText('Search projects'), 'tutor')
    expect(within(sidebar).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/projects/p2'])
    const catalog = screen.getByRole('region', { name: 'Your projects' })
    expect(within(catalog).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/projects/p2'])
  })

  it('says when the search finds nothing', async () => {
    app('/projects')
    await screen.findByRole('navigation', { name: 'Your projects' })
    await userEvent.type(screen.getByLabelText('Search projects'), 'zzz')
    expect(screen.getAllByText('No project matches your search.').length).toBeGreaterThan(0)
  })

  it('Ctrl+K jumps to the search box', async () => {
    app('/projects')
    await screen.findByRole('navigation', { name: 'Your projects' })
    await userEvent.keyboard('{Control>}k{/Control}')
    expect(screen.getByLabelText('Search projects')).toHaveFocus()
  })

  it('collapses and expands the sidebar without losing project navigation or keyboard focus', async () => {
    app('/projects/p1?tab=gaps')
    await screen.findByRole('region', { name: 'Gaps tools' })
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' })
    expect(toggle.closest('#workspace-sidebar')).not.toBeNull()
    expect(toggle.closest('header')).toBeNull()
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    expect(toggle).toHaveFocus()
    expect(toggle).toHaveAccessibleName('Expand sidebar')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('complementary', { name: 'Workspace sidebar' })).toHaveAttribute('data-collapsed', 'true')
    const workspaceNav = screen.getByRole('navigation', { name: 'Workspace', exact: true })
    for (const link of within(workspaceNav).getAllByRole('link')) {
      expect(link).toHaveAttribute('aria-label', link.getAttribute('title'))
    }
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), '/activity')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByRole('region', { name: 'Activity tools' })).toBeInTheDocument()
    const projects = screen.getByRole('navigation', { name: 'Your projects' })
    await userEvent.click(within(projects).getByRole('link', { name: P2.title }))
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText(P2.title)).toBeInTheDocument())
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAccessibleName('Collapse sidebar')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

  it('keeps the mobile drawer independent from desktop collapse and closes after picking a project', async () => {
    app('/projects/p1')
    const nav = await screen.findByRole('navigation', { name: 'Your projects' })
    await userEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByRole('button', { name: 'Close menu', expanded: true })).toHaveAttribute('aria-controls', 'workspace-sidebar')
    await userEvent.click(await within(nav).findByRole('link', { name: P2.title }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false'))
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('project page in the frame', () => {
  it('shows a retry screen, not a stuck skeleton or "not found", when the first load fails', async () => {
    client.getProject.mockRejectedValueOnce(new Error('backend down'))
    app('/projects/p1')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn't load this project")
    expect(alert).toHaveTextContent('backend down')
    expect(screen.queryByText('Project not found')).not.toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('navigation', { name: 'Project views' })).toBeInTheDocument()
    expect(client.getProject).toHaveBeenCalledTimes(2)
  })

  it('starts later stages with full-width chat and no permanent profile or results pane', async () => {
    app('/projects/p1')
    const nav = await screen.findByRole('navigation', { name: 'Project views' })
    expect(within(nav).getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(nav).getByRole('button', { name: 'Open Understand' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'Research profile' })).toBeNull()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Results', exact: true })).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('shows Papers on its own from the toolbar and brings the chat back with its draft', async () => {
    app('/projects/p1')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, 'Keep this draft')
    const nav = screen.getByRole('navigation', { name: 'Project views' })
    await openTool('Papers')
    expect(screen.getByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    expect(input).not.toBeVisible()
    expect(within(nav).getByRole('button', { name: 'Open Papers' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('complementary', { name: 'Research profile' })).toBeNull()
    await userEvent.click(within(nav).getByRole('button', { name: 'Chat' }))
    expect(screen.queryByRole('region', { name: 'Papers', exact: true })).toBeNull()
    expect(input).toBeVisible()
    expect(input).toHaveValue('Keep this draft')
  })

  it('starts on Chat during clarification and shows the profile only when Understand is picked', async () => {
    client.getProject.mockResolvedValueOnce(bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }))
    app('/projects/p1')
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeVisible()
    expect(screen.queryByRole('complementary', { name: 'Research profile' })).toBeNull()
    await openTool('Understand')
    expect(await screen.findByRole('complementary', { name: 'Research profile' })).toBeVisible()
  })

  it('can open the profile in later stages and go back to Chat without changing stages or sending a request', async () => {
    app('/projects/p1')
    await openTool('Understand')
    expect(screen.getByRole('complementary', { name: 'Research profile' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Research profile' })).toBeNull())
    expect(client.askAgent).not.toHaveBeenCalled()
  })

  it('keeps profile deep links working after clarification', async () => {
    app('/projects/p1?tab=profile')
    expect(await screen.findByRole('complementary', { name: 'Research profile' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Research profile' })).toBeNull())
  })

  it('keeps the view the user picked when a reply makes the server advance the stage', async () => {
    client.getProject.mockResolvedValueOnce(bundleOf(P1)).mockResolvedValueOnce(bundleOf({ ...P1, currentStage: 'understand' }))
    client.askAgent.mockResolvedValueOnce({ message: { id: 'advanced', role: 'agent', text: 'Stage updated.' }, reload: true })
    app('/projects/p1')
    await openTool('Understand')
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'Continue')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(await screen.findByText('Stage updated.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
    await openTool('Understand')
    expect(screen.getByRole('complementary', { name: 'Research profile' })).toBeVisible()
  })

  it('shows Papers by itself after a reply that points to it, and Chat still has the reply', async () => {
    client.askAgent.mockResolvedValueOnce({ message: { id: 'papers-answer', role: 'agent', text: 'Here are the papers.' }, tab: 'papers' })
    app('/projects/p1')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'Find papers')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(await screen.findByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }))
    expect(screen.getByText('Here are the papers.')).toBeVisible()
  })

  it('stays in Chat while a slash search is pending and never repeats the request', async () => {
    let finish!: (value: unknown) => void
    client.askAgent.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    app('/projects/p1')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), '/papers AI tutoring')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(screen.queryByRole('region', { name: 'Papers', exact: true })).toBeNull()
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
    finish({ message: { id: 'search-result', role: 'agent', text: 'Search completed.' }, tab: 'papers' })
    expect(await screen.findByText('Search completed.')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Papers', exact: true })).toBeNull()
    await openTool('Papers')
    expect(screen.getByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    expect(client.askAgent).toHaveBeenCalledTimes(1)
  })

  it('opens saved gaps from a deep link and verifies the explicitly selected gap once', async () => {
    let finish!: (value: unknown) => void
    client.askAgent.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    app('/projects/p1?tab=gaps')
    const inline = await screen.findByRole('region', { name: 'Gaps tools' })
    expect(within(inline).getByRole('table')).toBeInTheDocument()
    expect(within(inline).queryByRole('region', { name: 'Details: Missing populations' })).toBeNull()
    const open = within(inline).getByRole('button', { name: 'View details: Missing populations' })
    await userEvent.click(open)
    const detail = within(inline).getByRole('region', { name: 'Details: Missing populations' })
    expect(detail).toHaveFocus()
    await userEvent.click(within(detail).getByRole('button', { name: 'Verify this gap' }))
    const running = within(detail).getByRole('button', { name: 'Verifying…' })
    expect(running).toBeDisabled()
    await userEvent.click(running)
    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), 'Verify “Missing populations”', 'g2', expect.any(Function), undefined, 'g2', undefined,
    )
    finish({ message: { id: 'verified', role: 'agent', text: 'Verification finished.' } })
    expect(await screen.findByText('Verification finished.')).toBeInTheDocument()
    expect(within(detail).getByRole('button', { name: 'Verify this gap' })).toBeEnabled()
    await userEvent.click(within(inline).getByRole('button', { name: 'Hide details: Missing populations' }))
    expect(detail).not.toBeInTheDocument()
  })

  it('switching from Gaps back to Chat hides the gaps table', async () => {
    app('/projects/p1?tab=gaps')
    expect(await screen.findByRole('region', { name: 'Gaps tools' })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Gaps tools' })).toBeNull())
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeVisible()
  })

  it('fills a comparison command without running it and allows trailing instructions', async () => {
    app('/projects/p1')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, '/compare')
    await userEvent.click(screen.getByRole('option', { name: /\/compare/ }))
    expect(screen.queryByRole('region', { name: 'Compare tools' })).toBeNull()
    expect(input).toHaveValue('/compare ')
    expect(input).toHaveFocus()
    expect(screen.queryByText('Research tools')).toBeNull()
    expect(client.askAgent).not.toHaveBeenCalled()
    client.askAgent.mockResolvedValueOnce({ message: { id: 'comparison', role: 'agent', resultTab: 'matrix', text: 'Nhận xét.\n\n| Bài | Phương pháp |\n| --- | --- |\n| A | RCT |' }, tab: 'matrix' })
    await userEvent.type(input, 'so sánh về phương pháp')
    expect(screen.queryByRole('listbox')).toBeNull()
    await userEvent.keyboard('{Enter}')
    expect(client.askAgent).toHaveBeenCalledWith(expect.anything(), '/compare so sánh về phương pháp', undefined, expect.any(Function), undefined, undefined, undefined)
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Compare tools' })).toBeNull()
  })

  it('lists every available slash shortcut and supports arrow keys and Enter', async () => {
    app('/projects/p1')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, '/')
    const menu = screen.getByRole('listbox', { name: 'Chat commands' })
    expect(within(menu).getAllByRole('option')).toHaveLength(6)
    expect(within(menu).getByRole('option', { name: /\/papers/ })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(input).toHaveValue('/gaps ')
    expect(screen.queryByRole('listbox', { name: 'Chat commands' })).toBeNull()
    expect(client.askAgent).not.toHaveBeenCalled()
  })

  it('accepts an exact command from the open menu before a second Enter sends it', async () => {
    client.askAgent.mockResolvedValueOnce({ message: { id: 'compare', role: 'agent', text: 'Done', resultTab: 'matrix' }, tab: 'matrix' })
    app('/projects/p1')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, '/compare')
    await userEvent.keyboard('{Enter}')
    expect(input).toHaveValue('/compare ')
    expect(client.askAgent).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')
    expect(client.askAgent).toHaveBeenCalledTimes(1)
    expect(client.askAgent).toHaveBeenCalledWith(expect.anything(), '/compare', undefined, expect.any(Function), undefined, undefined, undefined)
  })

  it('dismisses slash suggestions on Escape without sending text, and can reopen them', async () => {
    app('/projects/p1')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, '/')
    await userEvent.keyboard('{Escape}{Enter}')
    expect(input).toHaveFocus()
    expect(input).toHaveValue('/')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(client.askAgent).not.toHaveBeenCalled()
    await userEvent.type(input, 'directions')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await userEvent.click(screen.getByRole('option', { name: /\/directions/ }))
    expect(input).toHaveValue('/directions ')
  })

  it('does not submit an unknown slash command or treat a slash inside normal text as a command', async () => {
    app('/projects/p1')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, '/unknown')
    expect(screen.getByText('Không có lệnh phù hợp. Gõ / để xem tất cả.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(client.askAgent).not.toHaveBeenCalled()
    await userEvent.clear(input)
    await userEvent.type(input, 'compare A/B')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input).toHaveValue('compare A/B')
  })

  it('offers the same slash commands during clarification without advancing the conversation', async () => {
    client.getProject.mockResolvedValueOnce(bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }))
    app('/projects/p1')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, '/profile')
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('complementary', { name: 'Research profile' })).toBeInTheDocument()
    expect(input).toHaveValue('')
    expect(input).toHaveFocus()
    expect(client.askAgent).not.toHaveBeenCalled()
  })

  it('sends a complete Papers command with the Send button', async () => {
    let complete!: () => void
    client.askAgent.mockImplementationOnce((_bundle, _text, _gap, update) => {
      update?.({ type: 'status', text: 'Đang tìm bài báo trên OpenAlex…' })
      update?.({ type: 'status', text: 'Đang viết tóm tắt kết quả…' })
      update?.({ type: 'text', delta: '**Đã định dạng**\n\n**Còn dang dở' })
      return new Promise((resolve) => {
        complete = () => resolve({ message: { id: 'papers', role: 'agent', resultTab: 'papers',
          text: '| Bài báo | Năm |\n| --- | --- |\n| Bài mẫu | 2026 |' }, tab: 'papers' })
      })
    })
    app('/projects/p1')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), '/papers')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(screen.queryByRole('region', { name: 'Papers', exact: true })).toBeNull()
    expect(await screen.findByText('Đang viết tóm tắt kết quả…')).toHaveAttribute('role', 'status')
    await userEvent.click(screen.getByText('Các bước vừa chạy'))
    expect(screen.getByText('Đang tìm bài báo trên OpenAlex…')).toBeVisible()
    expect(screen.getByText('Đã định dạng').tagName).toBe('STRONG')
    expect(screen.getByText('**Còn dang dở')).toBeVisible()
    complete()
    expect(await screen.findByRole('table')).toHaveTextContent('Bài mẫu')
    expect(screen.queryByText('**Còn dang dở')).toBeNull()
    expect(client.askAgent).toHaveBeenCalledTimes(1)
  })

  it('falls back to Chat for an unknown tab', async () => {
    app('/projects/p1?tab=nonsense')
    const nav = await screen.findByRole('navigation', { name: 'Project views' })
    expect(within(nav).getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('renders the saved report as agent Markdown and opens current review controls only on demand', async () => {
    client.askAgent.mockResolvedValueOnce({ message: { id: 'answer', role: 'agent', resultTab: 'gaps', text: 'Here are the saved gaps.\n\n| Gap | Status |\n| --- | --- |\n| Retention | Candidate |' }, tab: 'gaps' })
    app('/projects/p1')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }, { timeout: 5000 }), 'Show research gaps')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Gaps tools' })).toBeNull()
    expect(screen.getByText('Here are the saved gaps.')).toBeInTheDocument()
    const openGaps = screen.getByRole('button', { name: 'Mở tab Gaps' })
    await userEvent.click(openGaps)
    const list = await screen.findByRole('region', { name: 'Research gaps table' })
    expect(list).toHaveFocus()
    const scroll = vi.spyOn(list, 'scrollIntoView')
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }))
    await userEvent.click(screen.getByRole('button', { name: 'Mở tab Gaps' }))
    expect(list).toHaveFocus()
    expect(scroll).toHaveBeenCalledOnce()
    expect(client.askAgent).toHaveBeenCalledTimes(1)
  })

  it('opens available research directions from the saved gap report without a new chat turn', async () => {
    const project = bundleOf(P1)
    const unknown = { value: null, rationale: '' }
    project.directions = [{
      id: 'd1', gapId: 'g1', title: 'Measure transfer', rank: 1, problemStatement: '',
      researchQuestion: 'Does performance transfer?', rationale: '', method: '', resources: [],
      contribution: '', counterEvidence: [], uncertainties: [], feasibilityFactors: [], selection: 'proposed',
      novelty: unknown, feasibility: unknown, impact: unknown, source: 'verification',
    }]
    project.messages = [{ id: 'saved', role: 'agent', resultTab: 'gaps', text: 'Saved verification report' }]
    client.getProject.mockResolvedValue(project)
    app('/projects/p1')
    await userEvent.click(await screen.findByRole('button', { name: 'Mở tab Directions' }, { timeout: 5000 }))
    const directions = await screen.findByRole('region', { name: 'Research directions table' })
    expect(directions).toHaveFocus()
    const view = within(directions).getByRole('button', { name: 'View details: Measure transfer' })
    await userEvent.click(view)
    const detail = screen.getByRole('region', { name: 'Details: Measure transfer' })
    expect(detail).toHaveFocus()
    expect(detail).toHaveTextContent('Does performance transfer?')
    expect(screen.queryByText('Top ranked')).toBeNull()
    expect(client.askAgent).not.toHaveBeenCalled()
  })

  it('still honors explicit navigation to gap review when the reply is not a generated report', async () => {
    client.askAgent.mockResolvedValueOnce({ message: { id: 'review-help', role: 'agent', text: 'Chọn gap để kiểm chứng.' }, tab: 'gaps' })
    app('/projects/p1')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'verify gap')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(await screen.findByRole('region', { name: 'Gaps tools' })).toBeInTheDocument()
  })

  it('keeps failures visible without retrying the request or opening a result', async () => {
    client.askAgent.mockRejectedValueOnce(new Error('Service unavailable'))
    app('/projects/p1')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'Show research gaps')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable')
    expect(screen.queryByRole('region', { name: 'Gaps tools' })).toBeNull()
    expect(client.askAgent).toHaveBeenCalledTimes(1)
  })

  it('takes the project sections away when the user goes back to the dashboard', async () => {
    app('/projects/p1')
    await screen.findByRole('navigation', { name: 'Project views' })
    await userEvent.click(screen.getByRole('link', { name: 'Workspace' }))
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Project views' })).toBeNull())
  })

  it('keeps the project heading for screen readers and actions next to the breadcrumb instead of a large header', async () => {
    app('/projects/p2')
    expect(await screen.findByRole('heading', { level: 1, name: 'AI tutoring' })).toHaveClass('sr-only')
    expect(screen.queryByText('AI tutoring idea')).toBeNull()
    const trigger = await screen.findByLabelText('Project actions')
    expect(trigger.closest('#project-actions')).not.toBeNull()
    await userEvent.click(trigger)
    expect(screen.getByRole('button', { name: 'Rename project' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Delete project' })).toBeVisible()
  })
})
