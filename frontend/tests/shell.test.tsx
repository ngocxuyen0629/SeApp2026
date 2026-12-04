// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Gap, ProjectBundle, ProjectSummary, StageState } from '../src/types'
import { papers as samplePapers } from '../src/api/mock-data'
import { ApiError } from '../src/api/http'

const client = vi.hoisted(() => ({
  listProjects: vi.fn(), getProject: vi.fn(), askAgent: vi.fn(), patchPaper: vi.fn(),
  advanceStage: vi.fn(), reviewGap: vi.fn(), selectDirection: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(),
  confirmProfile: vi.fn(), searchAfterClarification: vi.fn(), verifyEvidence: vi.fn(), saveNote: vi.fn(), removePaper: vi.fn(), renameProject: vi.fn(), deleteProject: vi.fn(),
  createProject: vi.fn(), describeError: (e: unknown) => (e instanceof Error ? e.message : 'failed'),
  listSearches: vi.fn(), getSearchStage: vi.fn(), linkSearchPaper: vi.fn(), listAgentRuns: vi.fn(), getAgentSteps: vi.fn(),
  discoverProfileBenchmarks: vi.fn(), startBenchmarkPaperSearch: vi.fn(),
  listPaperPdfEvidence: vi.fn(), inspectPaperPdf: vi.fn(), suggestPaperPdfBenchmarks: vi.fn(), confirmPaperPdf: vi.fn(), getPaperPdfFile: vi.fn(), getSearchBenchmarkEvidence: vi.fn(),
  loadMissingEvidence: vi.fn(),
}))
vi.mock('../src/api/client', () => client)
vi.mock('../src/store/auth', () => ({ useAuth: () => ({ user: { name: 'Bob Tran', email: 'bob@x.dev' }, signOut: vi.fn() }) }))

import { Workspace } from '../src/components/layout/Workspace'
import { HomePage } from '../src/features/workspace/HomePage'
import { ProjectPage } from '../src/features/workspace/ProjectPage'
import { EvidencePage } from '../src/features/workspace/EvidencePage'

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
          <Route path="projects/:projectId/evidence" element={<EvidencePage />} />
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
  client.listPaperPdfEvidence.mockReset().mockResolvedValue([])
  client.inspectPaperPdf.mockReset()
  client.suggestPaperPdfBenchmarks.mockReset().mockResolvedValue([])
  client.confirmPaperPdf.mockReset()
  client.getSearchBenchmarkEvidence.mockResolvedValue([])
  client.listAgentRuns.mockResolvedValue([])
  client.getProject.mockImplementation(async (id: string) => bundleOf(id === 'p2' ? P2 : P1))
})

const pdfUpload = {
  uploadId: 'upload-1', title: 'A Math Paper', readStatus: 'read', reviewReasons: [],
  evidence: { benchmark: 'GSM8K', results: [], visual_observations: [] },
}

function submitPdfInspection() {
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Verify benchmark' })
  expect(button).toBeEnabled()
  // JSDOM's constraint validation cannot see the FileList assigned by userEvent.upload.
  fireEvent.submit(button.form!)
}

describe('Papers PDF upload', () => {
  it('offers PDF benchmarks with pages and waits for explicit inspection after selection', async () => {
    const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
    client.suggestPaperPdfBenchmarks.mockResolvedValueOnce([{ benchmark: 'GSM8K', page: 3 }, { benchmark: 'MATH', page: 5 }])
    client.inspectPaperPdf.mockResolvedValueOnce({ ...pdfUpload, evidence: { ...pdfUpload.evidence, benchmark: 'MATH' } })
    app('/projects/p1')
    await openTool('Papers')
    await userEvent.click(await screen.findByRole('button', { name: 'Upload PDF' }))
    await userEvent.upload(screen.getByLabelText('PDF file'), file)
    const suggestions = within(await screen.findByRole('region', { name: 'Suggested benchmarks' }))
    expect(suggestions.getByRole('button', { name: 'GSM8K · Page 3' })).toBeVisible()
    expect(client.suggestPaperPdfBenchmarks).toHaveBeenCalledExactlyOnceWith('p1', file)
    expect(screen.getByRole('textbox', { name: 'Benchmark' })).toHaveValue('')
    await userEvent.click(suggestions.getByRole('button', { name: 'MATH · Page 5' }))
    expect(screen.getByRole('textbox', { name: 'Benchmark' })).toHaveValue('MATH')
    expect(client.inspectPaperPdf).not.toHaveBeenCalled()
    submitPdfInspection()
    expect(client.inspectPaperPdf).toHaveBeenCalledExactlyOnceWith('p1', file, 'MATH')
  })

  it('keeps manual input usable while discarding suggestions for a replaced PDF', async () => {
    let completeOld!: (value: { benchmark: string; page: number }[]) => void
    client.suggestPaperPdfBenchmarks.mockImplementationOnce(() => new Promise(resolve => { completeOld = resolve }))
      .mockResolvedValueOnce([{ benchmark: 'Current', page: 7 }])
    app('/projects/p1')
    await openTool('Papers')
    await userEvent.click(await screen.findByRole('button', { name: 'Upload PDF' }))
    const input = screen.getByLabelText('PDF file')
    await userEvent.upload(input, new File(['%PDF-old'], 'old.pdf', { type: 'application/pdf' }))
    expect(screen.getByText('Finding benchmarks in the PDF…')).toBeVisible()
    await userEvent.type(screen.getByRole('textbox', { name: 'Benchmark' }), 'Manual')
    await userEvent.upload(input, new File(['%PDF-new'], 'new.pdf', { type: 'application/pdf' }))
    expect(await screen.findByRole('button', { name: 'Current · Page 7' })).toBeVisible()
    await act(async () => { completeOld([{ benchmark: 'Stale', page: 2 }]) })
    expect(screen.queryByRole('button', { name: 'Stale · Page 2' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Benchmark' })).toHaveValue('Manual')
    await userEvent.click(screen.getByRole('button', { name: 'Close', exact: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Upload PDF' }))
    expect(screen.queryByRole('region', { name: 'Suggested benchmarks' })).toBeNull()
  })

  it('accepts a benchmark and confirms the title for a new paper in an empty project', async () => {
    const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
    client.inspectPaperPdf.mockResolvedValueOnce(pdfUpload)
    client.confirmPaperPdf.mockResolvedValueOnce({ ...pdfUpload, title: 'A Revised Math Paper', paperId: 'paper-1' })
    client.listPaperPdfEvidence.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...pdfUpload, title: 'A Revised Math Paper', paperId: 'paper-1' }])
    app('/projects/p1')
    await openTool('Papers')
    await userEvent.click(await screen.findByRole('button', { name: 'Upload PDF' }))
    await userEvent.upload(screen.getByLabelText('PDF file'), file)
    await userEvent.type(screen.getByLabelText('Benchmark'), 'GSM8K')
    submitPdfInspection()
    expect(client.inspectPaperPdf).toHaveBeenCalledExactlyOnceWith('p1', file, 'GSM8K')
    const input = await screen.findByRole('textbox', { name: 'Paper title' })
    expect(input).toHaveValue('A Math Paper')
    await userEvent.clear(input)
    await userEvent.type(input, 'A Revised Math Paper')
    await userEvent.click(screen.getByRole('button', { name: 'Save paper' }))
    expect(client.confirmPaperPdf).toHaveBeenCalledExactlyOnceWith('p1', 'upload-1', 'A Revised Math Paper')
    await userEvent.click(await screen.findByText('Saved PDFs · 1'))
    expect(await screen.findByText('A Revised Math Paper')).toBeVisible()
    expect(screen.getByText('No benchmark scores')).toBeVisible()
  })

  it('uses the active benchmark and links a matched paper without asking for a title', async () => {
    const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
    client.listSearches.mockResolvedValueOnce([{ id: 's1', query: 'Word problems', provider: 'semanticscholar',
      status: 'COMPLETED', benchmarkSearch: true, benchmarks: ['GSM8K'], resultCount: 0, createdAt: '2026-11-28T00:00:00Z' }])
    client.getSearchStage.mockResolvedValue({ papers: [] })
    client.inspectPaperPdf.mockResolvedValueOnce({ ...pdfUpload, matchedPaperId: 'paper-1' })
    client.confirmPaperPdf.mockResolvedValueOnce({ ...pdfUpload, paperId: 'paper-1' })
    client.listPaperPdfEvidence.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...pdfUpload, paperId: 'paper-1' }])
    app('/projects/p1')
    await openTool('Papers')
    await screen.findByRole('region', { name: 'Search results by stage' })
    await userEvent.click(await screen.findByRole('button', { name: 'Upload PDF' }))
    await userEvent.upload(screen.getByLabelText('PDF file'), file)
    expect(screen.getByLabelText('Benchmark')).toHaveValue('GSM8K')
    submitPdfInspection()
    await waitFor(() => expect(client.confirmPaperPdf).toHaveBeenCalledExactlyOnceWith('p1', 'upload-1', undefined))
    expect(screen.queryByRole('textbox', { name: 'Paper title' })).toBeNull()
  })

  it('checks saved results after a timeout and lets the user resume a pending upload', async () => {
    const file = new File(['%PDF-test'], 'math.pdf', { type: 'application/pdf' })
    client.inspectPaperPdf.mockRejectedValueOnce(Object.assign(new Error('Request timed out'), { status: 408 }))
    client.listPaperPdfEvidence.mockResolvedValueOnce([]).mockResolvedValueOnce([pdfUpload]).mockResolvedValueOnce([pdfUpload])
    const view = app('/projects/p1')
    await openTool('Papers')
    await userEvent.click(await screen.findByRole('button', { name: 'Upload PDF' }))
    await userEvent.upload(screen.getByLabelText('PDF file'), file)
    await userEvent.type(screen.getByLabelText('Benchmark'), 'GSM8K')
    submitPdfInspection()
    const pending = await screen.findByRole('button', { name: 'Resume A Math Paper' })
    expect(client.listPaperPdfEvidence).toHaveBeenCalledTimes(2)
    expect(client.inspectPaperPdf).toHaveBeenCalledTimes(1)
    await userEvent.click(pending)
    expect(screen.getByRole('textbox', { name: 'Paper title' })).toHaveValue('A Math Paper')
    view.unmount()
    app('/projects/p1')
    await openTool('Papers')
    expect(await screen.findByRole('button', { name: 'Resume A Math Paper' })).toBeVisible()
  })

  it('restores saved evidence and revokes the authenticated PDF page URL after viewing', async () => {
    const blob = new Blob(['%PDF-test'], { type: 'application/pdf' })
    const create = vi.fn().mockReturnValue('blob:http://localhost/generated')
    const revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = create
      static revokeObjectURL = revoke
    })
    const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
    try {
      const row = { paper_title: pdfUpload.title, source_url: 'uploaded-pdf', page: 7, model: 'Model X', metric: 'Accuracy',
        split: 'test', protocol: '8-shot', score: '81.20', unit: '%', direction: 'higher', quote: 'Result 81.20%', protocol_quote: '8-shot' }
      client.listPaperPdfEvidence.mockResolvedValueOnce([{ ...pdfUpload, paperId: 'paper-1', reviewReasons: ['One row needs a protocol.'],
        evidence: { ...pdfUpload.evidence, results: [row], visual_observations: [{ ...row, model: 'Needs review' }] } }])
      client.getPaperPdfFile.mockResolvedValueOnce(blob)
      app('/projects/p1')
      await openTool('Papers')
      const uploads = within(await screen.findByRole('region', { name: 'Uploaded PDFs' }))
      await userEvent.click(uploads.getByText('Saved PDFs · 1'))
      expect(uploads.getByText('Verified')).toBeVisible()
      expect(uploads.getByText('Needs verification')).toBeVisible()
      expect(uploads.getByText('One row needs a protocol.')).toBeVisible()
      const chart = within(uploads.getByRole('list', { name: 'Score chart' }))
      await userEvent.click(chart.getByRole('button', { name: 'Open source for Model X, page 7' }))
      const dialog = await screen.findByRole('dialog', { name: 'A Math Paper · Page 7' })
      expect(await within(dialog).findByTitle('PDF contents')).toHaveAttribute('src', 'blob:http://localhost/generated#page=7')
      expect(client.getPaperPdfFile).toHaveBeenCalledExactlyOnceWith('p1', 'upload-1')
      expect(create).toHaveBeenCalledExactlyOnceWith(blob)
      await userEvent.click(within(dialog).getByRole('button', { name: 'Close PDF' }))
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:http://localhost/generated')
    } finally {
      vi.unstubAllGlobals()
      if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal)
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    }
  })

  it('refreshes the upload list when a linked paper is removed', async () => {
    const paper = { ...samplePapers[0], id: 'paper-1', title: pdfUpload.title }
    client.getProject.mockResolvedValue({ ...bundleOf(P1), papers: [paper] })
    client.listPaperPdfEvidence.mockResolvedValueOnce([{ ...pdfUpload, paperId: paper.id }])
    client.removePaper.mockImplementationOnce(async () => { client.getProject.mockResolvedValue(bundleOf(P1)) })
    app('/projects/p1')
    await openTool('Papers')
    expect(await screen.findByRole('region', { name: 'Uploaded PDFs' })).toBeVisible()
    await userEvent.click(screen.getByText('Notes and reading status'))
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove paper' }))
    expect(client.removePaper).toHaveBeenCalledExactlyOnceWith('p1', 'paper-1')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Uploaded PDFs' })).not.toBeInTheDocument())
  })

  it('keeps punctuation in freeform benchmark names when showing the active benchmark', async () => {
    client.listSearches.mockResolvedValueOnce([{ id: 's1', query: 'A-B', provider: 'semanticscholar',
      status: 'COMPLETED', benchmarkSearch: true, benchmarks: ['A-B'], resultCount: 0, createdAt: '2026-11-28T00:00:00Z' }])
    client.getSearchStage.mockResolvedValue({ papers: [] })
    client.listPaperPdfEvidence.mockResolvedValueOnce([{ ...pdfUpload, paperId: 'paper-1',
      evidence: { ...pdfUpload.evidence, benchmark: 'AB' } }])
    app('/projects/p1')
    await openTool('Papers')
    await userEvent.click(await screen.findByText('Saved PDFs · 1'))
    const other = await screen.findByText('PDFs for other benchmarks')
    expect(screen.getByText(pdfUpload.title)).not.toBeVisible()
    await userEvent.click(other)
    expect(screen.getByText(pdfUpload.title)).toBeVisible()
  })
})

describe('workspace frame', () => {
  it('prefills the search box without searching and keeps screened papers visible after submitting', async () => {
    const web = { plan: { name: 'WebArena', task: 'Web tasks', arxiv: '2307.13854' }, query: 'web agents', scope: 'Agents', survey: true }
    const jev = { plan: { name: 'JevBench', task: 'Decision tasks' }, query: 'System One', scope: 'Decision models', survey: true }
    client.discoverProfileBenchmarks.mockResolvedValue([web, jev])
    client.startBenchmarkPaperSearch.mockImplementation(async (_project: string, choice: typeof web) => ({ id: choice.plan.name }))
    let webCompleted = false
    client.getSearchStage.mockImplementation(async (id: string, view: string) => {
      if (id === 'JevBench') return { status: 'COMPLETED', papers: [{ id: 'jev-paper', title: 'Typed decision paper', authors: [] }] }
      if (webCompleted) return { status: 'COMPLETED', papers: [{ id: 'web-paper', title: 'Ranked web paper', authors: [] }] }
      return { status: 'RUNNING', papers: view === 'SCREENED' ? [{ id: 'web-paper', title: 'Screened web paper', authors: [] }] : [] }
    })
    app('/projects/p1')
    await openTool('Papers')
    expect(screen.queryByRole('button', { name: 'Find more papers' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Benchmark suggestions' }))
    const explorer = within(await screen.findByRole('region', { name: 'Benchmarks from Understand' }))
    expect(await explorer.findByText('Decision models')).toBeVisible()
    expect(client.startBenchmarkPaperSearch).not.toHaveBeenCalled()
    await userEvent.click(explorer.getByRole('button', { name: 'WebArena' }))
    const search = screen.getByRole('searchbox', { name: 'Search papers' })
    expect(search).toHaveValue('web agents')
    expect(search).toHaveFocus()
    expect(client.startBenchmarkPaperSearch).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')
    expect(await explorer.findByText('Screened web paper')).toBeVisible()
    expect(explorer.getByText('Screened papers')).toBeVisible()
    expect(explorer.getByRole('link', { name: 'Benchmark source' })).toHaveAttribute('href', 'https://arxiv.org/abs/2307.13854')
    await userEvent.click(explorer.getByRole('button', { name: 'JevBench' }))
    expect(search).toHaveValue('System One')
    await userEvent.click(screen.getByRole('button', { name: 'Search', exact: true }))
    expect(await explorer.findByText('Typed decision paper')).toBeVisible()
    expect(explorer.queryByText('Screened web paper')).not.toBeInTheDocument()
    webCompleted = true
    await userEvent.click(explorer.getByRole('button', { name: 'WebArena' }))
    expect(await explorer.findByText('Ranked web paper')).toBeVisible()
    expect(explorer.getByText('Ranked papers')).toBeVisible()
    expect(client.startBenchmarkPaperSearch.mock.calls).toEqual([['p1', web], ['p1', jev]])
  })

  it('refreshes expired benchmark choices and retries a failed search on demand', async () => {
    const web = { plan: { name: 'WebArena', task: 'Web tasks' }, query: 'web agents', scope: null, survey: true }
    client.discoverProfileBenchmarks.mockResolvedValue([web])
    client.startBenchmarkPaperSearch.mockRejectedValueOnce(new ApiError('Benchmark choices expired', 409))
      .mockResolvedValueOnce({ id: 'failed' }).mockResolvedValueOnce({ id: 'retried' })
    client.getSearchStage.mockImplementation(async (id: string) => ({
      status: id === 'failed' ? 'FAILED' : 'COMPLETED',
      papers: [{ id: 'paper', title: id === 'failed' ? 'Saved partial paper' : 'Completed paper' }],
    }))
    app('/projects/p1')
    await openTool('Papers')
    await userEvent.click(screen.getByRole('button', { name: 'Benchmark suggestions' }))
    const explorer = within(await screen.findByRole('region', { name: 'Benchmarks from Understand' }))
    await userEvent.click(await explorer.findByRole('button', { name: 'WebArena' }))
    await userEvent.click(screen.getByRole('button', { name: 'Search', exact: true }))
    expect(await explorer.findByText('Benchmark choices expired')).toBeVisible()
    await userEvent.click(explorer.getByRole('button', { name: 'Refresh benchmarks' }))
    await userEvent.click(await explorer.findByRole('button', { name: 'Retry paper search' }))
    expect(await explorer.findByText('Saved partial paper')).toBeVisible()
    await userEvent.click(explorer.getByRole('button', { name: 'Retry paper search' }))
    expect(await explorer.findByText('Completed paper')).toBeVisible()
    expect(client.discoverProfileBenchmarks).toHaveBeenCalledTimes(2)
    expect(client.startBenchmarkPaperSearch).toHaveBeenCalledTimes(3)
  })

  it('shows a retryable banner when projects fail to load instead of pretending the list is empty', async () => {
    client.listProjects.mockRejectedValueOnce(new Error('network down'))
    app('/projects')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/couldn't load your projects/i)
    expect(screen.getByText('Projects could not be loaded.')).toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    const list = screen.getByRole('navigation', { name: 'Your projects' })
    expect(await within(list).findByRole('link', { name: P1.title })).toBeInTheDocument()
    expect(screen.queryByText('Projects could not be loaded.')).toBeNull()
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
    await userEvent.click(stages.getByRole('button', { name: 'Checked' }))
    expect(await stages.findByText('Verified paper')).toBeVisible()
    expect(stages.getByText('Abstract only')).toBeVisible()
    await userEvent.click(stages.getByRole('button', { name: 'All found' }))
    expect(await stages.findByText('Screened candidate')).toBeVisible()
    expect(stages.getByText('Full text unavailable')).toBeVisible()
    await userEvent.click(stages.getByRole('button', { name: 'Add Screened candidate to the project' }))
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
    expect(stages.getByText('Checking papers for source-backed scores…')).toBeVisible()
    expect(await stages.findByText('Cedar 7B', {}, { timeout: 4500 })).toBeVisible()
    expect(stages.getByText('Checking for more scores…')).toBeVisible()
  }, 8000)

  it('requires an included paper to compare and keeps the selected search as context', async () => {
    const shared = { provider: 'semanticscholar', status: 'COMPLETED', benchmarkSearch: true, resultCount: 0 }
    client.listSearches.mockResolvedValue([
      { ...shared, id: 'gsm', query: 'GSM8K', benchmarks: ['GSM8K'], createdAt: '2026-11-29T00:00:00Z' },
      { ...shared, id: 'city', query: 'Cityscapes', benchmarks: ['BDD100K', 'Cityscapes'], createdAt: '2026-11-28T00:00:00Z' },
    ])
    client.getSearchStage.mockResolvedValue({ papers: [] })
    const project = bundleOf(P1)
    const paper = { ...samplePapers[0], selection: 'candidate' as const }
    client.getProject.mockResolvedValue({ ...project, papers: [paper] })
    client.patchPaper.mockImplementationOnce(async () => {
      client.getProject.mockResolvedValue({ ...project, papers: [{ ...paper, selection: 'selected' }] })
    })
    client.askAgent.mockResolvedValueOnce({ message: { id: 'city-report', role: 'agent', text: 'Cityscapes report', resultTab: 'matrix' } })
    app('/projects/p1')
    await openTool('Papers')
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Choose literature search' }), 'city')
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Choose benchmark to compare' }), 'Cityscapes')
    expect(screen.getByRole('button', { name: 'Compare papers', exact: true })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Compare Cityscapes benchmark scores' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add to comparison', exact: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Compare 1 paper', exact: true }))

    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'Compare methods',
      undefined, expect.any(Function), undefined, undefined, { searchId: 'city', benchmark: 'Cityscapes' })
    expect(await screen.findByRole('region', { name: 'Compare tools' })).toBeVisible()
    expect(screen.queryByText('Cityscapes report')).toBeNull()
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

    await userEvent.click(screen.getByRole('button', { name: 'Checked' }))
    expect(await screen.findByText('Verified Atlas paper')).toBeVisible()
    expect(within(details).getByText('Atlas 7B produces 88.2 accuracy.')).toBeVisible()
    expect(multilingual.getByText('Willow 7B')).toBeVisible()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Choose benchmark to compare' }), 'Alternate')
    expect(await screen.findByText('No source-backed baseline measurements were saved for Alternate.')).toBeVisible()
    const search = screen.getByRole('combobox', { name: 'Choose literature search' })
    await userEvent.selectOptions(search, 'empty')
    expect(await screen.findByText('No source-backed baseline measurements were saved for this search.')).toBeVisible()
    await userEvent.selectOptions(search, 'old')
    const chart = await screen.findByRole('list', { name: 'Score chart' })
    expect(within(chart).getByText('Historical model')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Baseline comparison' })).not.toBeInTheDocument()
  })

  it('confirms the profile before starting an automatic paper report and can retry the search alone', async () => {
    const before = bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) })
    before.profileMeta = { version: 3, canConfirm: true, status: 'IN_PROGRESS', blocking: [] } as ProjectBundle['profileMeta']
    before.profile = [{ key: 'topic', label: 'Topic', value: 'Sleep and memory', status: 'confirmed' }] as ProjectBundle['profile']
    const after = { ...before, project: P1, automaticSearchRequested: true,
      profileMeta: { ...before.profileMeta!, status: 'CLARIFIED' as const } }
    client.getProject.mockResolvedValue(before)
    client.confirmProfile.mockImplementationOnce(async () => { client.getProject.mockResolvedValue(after) })
    client.searchAfterClarification.mockRejectedValueOnce(new Error('OpenAlex unavailable')).mockResolvedValueOnce({
      id: 'report', role: 'agent', text: 'Tự động tìm bài sau khi xác nhận hồ sơ', resultTab: 'papers', automaticPaperReport: true,
    })
    app('/projects/p1?tab=profile')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm & find papers' }))
    await waitFor(() => expect(client.confirmProfile).toHaveBeenCalledExactlyOnceWith('p1', 3, true))
    await waitFor(() => expect(client.searchAfterClarification).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('OpenAlex unavailable', undefined, { timeout: 5000 })).toBeVisible()
    expect(client.confirmProfile.mock.invocationCallOrder[0]).toBeLessThan(client.searchAfterClarification.mock.invocationCallOrder[0])
    expect(screen.getByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Retry paper search' }))
    await waitFor(() => expect(screen.queryByText('OpenAlex unavailable')).toBeNull())
    expect(screen.getByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    expect(screen.queryByText('Tự động tìm bài sau khi xác nhận hồ sơ')).toBeNull()
    expect(client.searchAfterClarification).toHaveBeenCalledTimes(2)
    expect(client.confirmProfile).toHaveBeenCalledTimes(1)
    expect(client.askAgent).not.toHaveBeenCalled()
  }, 10000)

  it('restores a pending automatic search after reload without running it again', async () => {
    client.getProject.mockResolvedValue({ ...bundleOf(P1), automaticSearchRequested: true })
    app('/projects/p1?tab=profile')
    await screen.findByRole('complementary', { name: 'Research profile' }, { timeout: 5000 })
    expect(screen.queryByRole('button', { name: 'Retry paper search' })).toBeNull()
    await openTool('Papers')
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
    client.askAgent.mockResolvedValueOnce({ message: { id: 'a', role: 'agent', text: 'Bạn muốn đo kết quả nào?', clarification: true } })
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
      .mockResolvedValueOnce({ message: { id: 'a', role: 'agent', text: 'Bạn muốn đo kết quả nào?', clarification: true } })
    app('/projects/p1', { startClarification: true })
    expect(await screen.findByRole('alert')).toHaveTextContent('Lượt đầu bị gián đoạn')
    await userEvent.click(await screen.findByRole('button', { name: 'Try again with my idea' }, { timeout: 5000 }))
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
    expect(screen.getByText('Writing a reply…')).toBeVisible()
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
    const projectLinks = () => within(sidebar).getAllByRole('link').map((a) => a.getAttribute('href')).filter((href) => href !== '/projects')
    await waitFor(() => expect(projectLinks()).toHaveLength(2))
    await userEvent.type(screen.getByLabelText('Search projects'), 'tutor')
    expect(projectLinks()).toEqual(['/projects/p2'])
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
    const allProjects = within(screen.getByRole('navigation', { name: 'Your projects' })).getByRole('link', { name: 'All projects' })
    expect(allProjects).toHaveAttribute('title', 'All projects')
    expect(screen.queryByRole('navigation', { name: 'Workspace', exact: true })).not.toBeInTheDocument()
    await openTool('Activity')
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

describe('sidebar project menu', () => {
  const sidebarLinks = () => within(screen.getByRole('navigation', { name: 'Your projects' })).getAllByRole('link')
    .filter((a) => a.getAttribute('href') !== '/projects').map((a) => a.querySelector('.sidebar-label')?.textContent)
  const groupOf = (title: string) => screen.getByRole('link', { name: new RegExp(`^${title}`) }).closest('section')?.querySelector('h2')?.textContent

  it('shows each project step as a ring, groups the list, and has one link to all projects', async () => {
    app('/projects/p2')
    const nav = await screen.findByRole('navigation', { name: 'Your projects' })
    const all = within(nav).getByRole('link', { name: 'All projects' })
    expect(all).toHaveAttribute('href', '/projects')
    expect(all).toHaveTextContent('2')
    expect(within(nav).getByRole('link', { name: P2.title })).toHaveAccessibleDescription('Step 3 of 6 · Compare papers')
    expect(within(nav).getByRole('link', { name: P1.title })).toHaveAccessibleDescription('Step 2 of 6 · Find papers')
    // Which time section depends on today's date; tests/project-groups.test.ts pins the clock for that.
    expect(groupOf(P1.title)).toMatch(/^(Today|Previous 7 days|Previous 30 days|Older)$/)
    await userEvent.type(screen.getByLabelText('Search projects'), 'tutoring')
    expect(all).toHaveTextContent('1/2')
    expect(sidebarLinks()).toEqual([P2.title])
  })


  it('pins a project to the top of the list and keeps it pinned after a reload', async () => {
    const { unmount } = app('/projects')
    await userEvent.click(await screen.findByRole('button', { name: `More actions for ${P2.title}` }))
    const menu = screen.getByRole('menu', { name: `Actions for ${P2.title}` })
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent?.trim())).toEqual(['Pin', 'Rename', 'Delete'])
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Pin' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(sidebarLinks()).toEqual([P2.title, P1.title])
    expect(screen.getByRole('link', { name: `${P2.title}, pinned` })).toBeInTheDocument()
    expect(groupOf(P2.title)).toBe('Pinned')
    unmount()
    app('/projects')
    await waitFor(() => expect(sidebarLinks()).toEqual([P2.title, P1.title]))
    await userEvent.click(screen.getByRole('button', { name: `More actions for ${P2.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Unpin' }))
    expect(sidebarLinks()).toEqual([P1.title, P2.title])
  })

  it('renames in place, refreshes the list, and Escape cancels without saving', async () => {
    client.renameProject.mockResolvedValue(undefined)
    app('/projects')
    await userEvent.click(await screen.findByRole('button', { name: `More actions for ${P1.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Project title' })
    await userEvent.keyboard('{Escape}')
    expect(input).not.toBeInTheDocument()
    expect(client.renameProject).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: `More actions for ${P1.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    client.listProjects.mockResolvedValue([{ ...P1, title: 'Sleep study' }, P2])
    await userEvent.clear(screen.getByRole('textbox', { name: 'Project title' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Project title' }), 'Sleep study{Enter}')
    await waitFor(() => expect(sidebarLinks()).toEqual(['Sleep study', P2.title]))
    expect(client.renameProject).toHaveBeenCalledTimes(1)
    expect(client.renameProject).toHaveBeenCalledWith('p1', 'Sleep study')
  })

  it('keeps the typed title and shows why when a rename fails', async () => {
    client.renameProject.mockRejectedValueOnce(new Error('Could not rename project'))
    app('/projects')
    await userEvent.click(await screen.findByRole('button', { name: `More actions for ${P1.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    await userEvent.clear(screen.getByRole('textbox', { name: 'Project title' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Project title' }), 'Revised title{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not rename project')
    expect(screen.getByRole('textbox', { name: 'Project title' })).toHaveValue('Revised title')
  })

  it('closes the menu on Escape and returns focus to the ⋮ button', async () => {
    app('/projects')
    const trigger = await screen.findByRole('button', { name: `More actions for ${P1.title}` })
    await userEvent.click(trigger)
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('keeps the dialog open with the reason when a delete fails', async () => {
    client.deleteProject.mockRejectedValueOnce(new Error('Could not delete project'))
    app('/projects')
    await userEvent.click(await screen.findByRole('button', { name: `More actions for ${P1.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('papers, gaps and history')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not delete project')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('deletes the open project only after confirming, then returns to the project list', async () => {
    client.deleteProject.mockResolvedValue(undefined)
    app('/projects/p1')
    await userEvent.click(await screen.findByRole('button', { name: `More actions for ${P1.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('alertdialog', { name: `Delete “${P1.title}”?` })
    expect(client.deleteProject).not.toHaveBeenCalled()
    client.listProjects.mockResolvedValue([P2])
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(client.deleteProject).toHaveBeenCalledWith('p1')
    await waitFor(() => expect(sidebarLinks()).toEqual([P2.title]))
    expect(await screen.findByRole('region', { name: 'Your projects' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Project views' })).not.toBeInTheDocument()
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

  it('opens on Overview, and Clarify has the chat beside the profile and no Chat view', async () => {
    client.getProject.mockResolvedValueOnce(bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }))
    app('/projects/p1')
    const nav = await screen.findByRole('navigation', { name: 'Project views' })
    expect(within(nav).getByRole('button', { name: 'Open Overview' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('region', { name: 'Overview tools' })).toBeVisible()
    expect(within(nav).queryByRole('button', { name: 'Chat' })).toBeNull()
    await openTool('Clarify')
    expect(within(nav).getByRole('button', { name: 'Open Clarify' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeVisible()
    expect(screen.getByRole('complementary', { name: 'Research profile' })).toBeVisible()
    expect(screen.getByRole('region', { name: 'Chat' }).closest('.understand-split'))
      .toContainElement(screen.getByRole('complementary', { name: 'Research profile' }))
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('keeps the chat draft while another view is open', async () => {
    client.getProject.mockResolvedValueOnce(bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }))
    app('/projects/p1?tab=profile')
    const input = await screen.findByRole('textbox', { name: 'Message' })
    await userEvent.type(input, 'Keep this draft')
    await openTool('Papers')
    expect(screen.getByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    expect(input).not.toBeVisible()
    await openTool('Clarify')
    expect(input).toBeVisible()
    expect(input).toHaveValue('Keep this draft')
    expect(client.askAgent).not.toHaveBeenCalled()
  })

  it('keeps the conversation readable but has no message box after clarification', async () => {
    const project = bundleOf(P1)
    project.messages = [
      { id: 'q', role: 'agent', text: 'Which outcome matters?', clarification: true },
      { id: 'w', role: 'user', text: 'Find papers', clarification: false },
      { id: 'r', role: 'agent', resultTab: 'papers', text: 'Saved search report', clarification: false },
    ]
    client.getProject.mockResolvedValue(project)
    app('/projects/p1?tab=profile')
    expect(await screen.findByText('Which outcome matters?', undefined, { timeout: 5000 })).toBeVisible()
    expect(screen.queryByText('Saved search report')).toBeNull()
    expect(screen.queryByText('Find papers')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Chat' })).queryByRole('button', { name: /tab|paper list/i })).toBeNull()
  })

  it('Overview points at the step in progress and at what is waiting on the user', async () => {
    app('/projects/p1')
    const overview = await screen.findByRole('region', { name: 'Overview tools' })
    expect(within(overview).getByText('Step 2 of 6 · Find papers', { exact: false })).toBeVisible()
    expect(within(overview).getByText('Find papers and include at least one you want to use.')).toBeVisible()
    await userEvent.click(within(overview).getByRole('button', { name: /Continue: Papers/ }))
    expect(screen.getByRole('button', { name: /^Open Papers/ })).toHaveAttribute('aria-pressed', 'true')
    await openTool('Overview')
    await userEvent.click(within(overview).getByRole('button', { name: /2 gaps not validated yet/ }))
    expect(screen.getByRole('button', { name: /^Open Gaps/ })).toHaveAttribute('aria-pressed', 'true')
    await openTool('Overview')
    await userEvent.click(within(overview).getByRole('button', { name: /^Compare: 0/ }))
    expect(screen.getByRole('button', { name: /^Open Compare/ })).toHaveAttribute('aria-pressed', 'true')
    expect(client.askAgent).not.toHaveBeenCalled()
  })

  it('Overview uses its own next-step words, never the server hint or blocked reason', async () => {
    const project = bundleOf(P1)
    project.journey = { current: 'literature', percent: 17, hint: 'Hãy tìm bài báo', steps: [
      { id: 'literature', status: 'in_progress', unlocked: true, canComplete: false, blockedReason: 'Chặng LITERATURE_DISCOVERY yêu cầu có ít nhất 1 bài báo' }] }
    client.getProject.mockResolvedValue(project)
    app('/projects/p1')
    const overview = await screen.findByRole('region', { name: 'Overview tools' })
    expect(within(overview).getByText('Find papers and include at least one you want to use.')).toBeVisible()
    expect(screen.queryByText(/LITERATURE_DISCOVERY|Hãy/)).toBeNull()
  })

  it('falls back to Overview for an unknown or old tab address', async () => {
    app('/projects/p1?tab=chat')
    const nav = await screen.findByRole('navigation', { name: 'Project views' })
    expect(within(nav).getByRole('button', { name: 'Open Overview' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('region', { name: 'Overview tools' })).toBeVisible()
  })

  it('stays on Clarify when a clarification reply makes the server advance the stage', async () => {
    const clarifying = bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) })
    client.getProject.mockResolvedValueOnce(clarifying).mockResolvedValueOnce(bundleOf({ ...P1, currentStage: 'clarify', stages: stages(0) }))
    client.askAgent.mockResolvedValueOnce({ message: { id: 'advanced', role: 'agent', text: 'Stage updated.', clarification: true }, reload: true })
    app('/projects/p1?tab=profile')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'Continue')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(await screen.findByText('Stage updated.')).toBeVisible()
    expect(screen.getByText('Continue')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Open Clarify' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByText('Stage updated.')).toHaveLength(1)
  })

  it('runs a search from Papers once, shows its progress above the views and its summary as a notice', async () => {
    let complete!: () => void
    client.askAgent.mockImplementationOnce((_bundle, _text, _gap, update) => {
      update?.({ type: 'status', text: 'Đang tìm bài báo trên OpenAlex…' })
      update?.({ type: 'status', text: 'Đang viết tóm tắt kết quả…' })
      return new Promise((resolve) => {
        complete = () => resolve({ message: { id: 'search', role: 'agent', text: 'Đã thêm **3** bài mới.' }, tab: 'papers', reload: true })
      })
    })
    app('/projects/p1?tab=papers')
    await userEvent.click(await screen.findByRole('button', { name: 'Search', exact: true }))
    expect(await screen.findByText('Đang viết tóm tắt kết quả…')).toHaveAttribute('role', 'status')
    await userEvent.click(screen.getByText('Steps completed so far'))
    expect(screen.getByText('Đang tìm bài báo trên OpenAlex…')).toBeVisible()
    expect(screen.getByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Search', exact: true })).toBeDisabled()
    complete()
    expect(await screen.findByText('3')).toHaveProperty('tagName', 'STRONG')
    expect(screen.queryByText('Đang viết tóm tắt kết quả…')).toBeNull()
    expect(screen.getByRole('region', { name: 'Papers', exact: true })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss message' }))
    expect(screen.queryByText('3')).toBeNull()
    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'Find papers', undefined, expect.any(Function), undefined, undefined, undefined)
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
    await userEvent.click(within(detail).getByRole('button', { name: 'Validate this gap' }))
    const running = within(detail).getByRole('button', { name: 'Validating…' })
    expect(running).toBeDisabled()
    await userEvent.click(running)
    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), 'Verify “Missing populations”', 'g2', expect.any(Function), undefined, 'g2', undefined,
    )
    finish({ message: { id: 'verified', role: 'agent', text: 'Verification finished.' } })
    expect(await screen.findByText('Verification finished.')).toBeInTheDocument()
    expect(within(detail).getByRole('button', { name: 'Validate this gap' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Open Gaps' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(within(inline).getByRole('button', { name: 'Hide details: Missing populations' }))
    expect(detail).not.toBeInTheDocument()
  })

  it('keeps a saved gap report out of view and stays on Gaps', async () => {
    client.askAgent.mockResolvedValueOnce({ message: { id: 'answer', role: 'agent', resultTab: 'gaps', text: 'Here are the saved gaps.\n\n| Gap | Status |\n| --- | --- |\n| Retention | Candidate |' }, tab: 'gaps' })
    app('/projects/p1?tab=gaps')
    await userEvent.click(await screen.findByRole('button', { name: 'Look for gaps again' }))
    await waitFor(() => expect(client.askAgent).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Look for gaps again' })).toBeEnabled())
    expect(screen.queryByText('Here are the saved gaps.')).toBeNull()
    expect(screen.getByRole('region', { name: 'Gaps tools' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Mở tab Gaps' })).toBeNull()
  })

  it('runs the gap search when Compare hands off to Gaps for the first time', async () => {
    const project = bundleOf(P1)
    project.gaps = []
    project.papers = [{ ...samplePapers[0], id: 'compared', selection: 'selected' }]
    project.analyses = [{ paperId: 'compared', extractedAt: 't', cells: {} } as ProjectBundle['analyses'][number]]
    client.getProject.mockResolvedValue(project)
    client.askAgent.mockResolvedValueOnce({ message: { id: 'gaps', role: 'agent', resultTab: 'gaps', text: 'Gap report' }, tab: 'gaps' })
    app('/projects/p1?tab=matrix')
    await userEvent.click(await screen.findByRole('button', { name: 'Find gaps' }))
    expect(await screen.findByRole('region', { name: 'Gaps tools' })).toBeVisible()
    expect(client.askAgent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'Show research gaps', undefined, expect.any(Function), undefined, undefined, undefined)
  })

  it('opens the view a step points to and shows its guidance as a notice', async () => {
    client.askAgent.mockResolvedValueOnce({ message: { id: 'review-help', role: 'agent', text: 'Chọn gap để kiểm chứng.' }, tab: 'gaps' })
    app('/projects/p1?tab=papers')
    await userEvent.click(await screen.findByRole('button', { name: 'Search', exact: true }))
    expect(await screen.findByRole('region', { name: 'Gaps tools' })).toBeVisible()
    expect(screen.getByText('Chọn gap để kiểm chứng.')).toBeVisible()
  })

  it('keeps failures visible without retrying the request or opening a result', async () => {
    client.askAgent.mockRejectedValueOnce(new Error('Service unavailable'))
    app('/projects/p1?tab=papers')
    await userEvent.click(await screen.findByRole('button', { name: 'Search', exact: true }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable')
    expect(within(screen.getByRole('region', { name: 'Papers', exact: true })).getByRole('alert')).toHaveTextContent('Service unavailable')
    await openTool('Gaps')
    expect(screen.getByText('Service unavailable')).not.toBeVisible()
    await openTool('Papers')
    expect(screen.getByText('Service unavailable')).toBeVisible()
    expect(client.askAgent).toHaveBeenCalledTimes(1)
  })

  it('opens Evidence as a project view, also from the old standalone address', async () => {
    client.loadMissingEvidence.mockResolvedValue([])
    app('/projects/p1/evidence')
    const view = await screen.findByRole('region', { name: 'Evidence tools' })
    expect(within(view).getByRole('heading', { level: 2, name: 'Evidence' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Evidence' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(within(screen.getByRole('complementary', { name: 'Workspace sidebar' })).queryByRole('link', { name: 'Evidence' })).toBeNull()
  })

  it('takes the project sections away when the user goes back to the dashboard', async () => {
    app('/projects/p1')
    await screen.findByRole('navigation', { name: 'Project views' })
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Projects' }))
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Project views' })).toBeNull())
  })

  it('keeps the project heading for screen readers and actions next to the breadcrumb instead of a large header', async () => {
    app('/projects/p2')
    expect(await screen.findByRole('heading', { level: 1, name: 'AI tutoring' })).toHaveClass('sr-only')
    // The idea is part of the Overview view, not a large page header.
    expect(within(await screen.findByRole('region', { name: 'Overview tools' })).getByText('AI tutoring idea')).toBeVisible()
    expect(screen.getAllByText('AI tutoring idea')).toHaveLength(1)
    // Rename and delete are in the sidebar's ⋮ menu, not repeated in the project toolbar.
    expect(screen.queryByLabelText('Project actions')).toBeNull()
    expect(screen.getByRole('button', { name: `More actions for ${P2.title}` })).toBeInTheDocument()
  })

  it('syncs an auto-generated project title into the sidebar after a chat refresh', async () => {
    client.askAgent.mockImplementationOnce(async () => {
      client.getProject.mockResolvedValue({
        ...bundleOf({ ...P2, title: 'Auto-named AI tutoring' }),
      })
      return { message: { id: 'a1', role: 'agent', text: 'Clarifying…' }, reload: true }
    })
    client.getProject.mockResolvedValueOnce(bundleOf({ ...P2, currentStage: 'clarify', stages: stages(0) }))
    app('/projects/p2?tab=profile')
    const yourProjects = await screen.findByRole('navigation', { name: 'Your projects' })
    expect(within(yourProjects).getByRole('link', { name: 'AI tutoring' })).toBeInTheDocument()
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'AI tutoring for Python')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(await within(yourProjects).findByRole('link', { name: 'Auto-named AI tutoring' })).toBeInTheDocument()
  })
})
