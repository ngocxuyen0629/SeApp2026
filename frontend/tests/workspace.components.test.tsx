// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Evidence, Journey, Paper, ProfileField, ProfileMeta, ProjectBundle } from '../src/types'

const client = vi.hoisted(() => ({
  advanceStage: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(), confirmProfile: vi.fn(),
  saveNote: vi.fn(), removePaper: vi.fn(), renameProject: vi.fn(), deleteProject: vi.fn(),
  listAgentRuns: vi.fn(), listSearches: vi.fn(), addPaperManually: vi.fn(), getAgentSteps: vi.fn(),
  searchOpenAlexPapers: vi.fn(), getSearchStage: vi.fn(),
  toSearchPaper: (paper: Paper) => paper,
  listPaperPdfs: vi.fn(), getSearchBenchmarkEvidence: vi.fn(),
  describeError: (e: unknown) => (e instanceof Error ? e.message : 'failed'),
}))
vi.mock('../src/api/client', () => client)

const store = vi.hoisted(() => ({ bundle: null as unknown, refresh: vi.fn(), updatePaper: vi.fn(), reviewGap: vi.fn(), setDirection: vi.fn() }))
vi.mock('../src/store/project', () => ({
  useProject: () => ({ status: 'ready', bundle: store.bundle, thinking: false, ...store }),
}))

import { ActivityPanel } from '../src/features/workspace/ActivityPanel'
import { JourneyBar } from '../src/features/workspace/JourneyBar'
import { ProfilePanel } from '../src/features/workspace/ProfilePanel'
import { ResultsPanel } from '../src/features/workspace/ResultsPanel'
import { ChatPanel } from '../src/features/workspace/ChatPanel'
import { ChatResults } from '../src/features/workspace/ChatResults'
import { ProjectHeader } from '../src/features/workspace/ProjectHeader'

const step = (id: Journey['steps'][number]['id'], status: Journey['steps'][number]['status'], over: Partial<Journey['steps'][number]> = {}) =>
  ({ id, status, unlocked: status !== 'not_started', canComplete: false, blockedReason: null, ...over })

function bundle(over: Partial<ProjectBundle> = {}): ProjectBundle {
  return {
    project: { id: 'p1', title: 'Tutoring', originalIdea: 'idea', domain: '', currentStage: 'clarify', updatedAt: '2026-11-04T10:00:00Z', paperCount: 0, gapCount: 0, stages: [] },
    profile: [], profileMeta: null, clarification: null, journey: null, messages: [], papers: [], analyses: [], evidence: [], gaps: [], directions: [], history: [],
    searchScope: { sources: [], queries: [], ranAt: '', totalRetrieved: 0 },
    ...over,
  }
}
const set = (b: ProjectBundle) => { store.bundle = b }

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  Object.values(client).forEach((f) => typeof f === 'function' && 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockResolvedValue(undefined))
  store.refresh.mockResolvedValue(undefined)
  client.listAgentRuns.mockResolvedValue([])
  client.listSearches.mockResolvedValue([])
  client.searchOpenAlexPapers.mockResolvedValue({ id: 'run' })
  client.listPaperPdfs.mockResolvedValue([])
  client.getSearchBenchmarkEvidence.mockResolvedValue([])
  client.getAgentSteps.mockResolvedValue([])
})

describe('JourneyBar', () => {
  const journey = (steps: Journey['steps'], hint = 'Pick papers'): Journey => ({ current: 'literature', percent: 17, hint, steps })

  it('shows nothing until the server says the current step can be completed', () => {
    // the server's own text is Vietnamese with raw stage names; it must not reach the screen
    set(bundle({ journey: journey([step('literature', 'in_progress', { blockedReason: 'Chặng LITERATURE_DISCOVERY yêu cầu có ít nhất 1 bài báo' })], 'Hãy tìm bài báo') }))
    const { container } = render(<JourneyBar />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText(/LITERATURE_DISCOVERY|Hãy/)).toBeNull()
  })

  it('lets the user finish a step the server says is complete, then refreshes', async () => {
    set(bundle({ journey: journey([step('literature', 'in_progress', { canComplete: true })]) }))
    render(<JourneyBar />)
    expect(screen.getByRole('button', { name: /Mark “Find papers” done/ })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Mark “Find papers” done/ }))
    expect(client.advanceStage).toHaveBeenCalledWith('p1', 'literature')
    await waitFor(() => expect(store.refresh).toHaveBeenCalled())
  })

  it('shows the server refusal and does not refresh', async () => {
    client.advanceStage.mockRejectedValueOnce(new Error('Stage needs a selected paper'))
    set(bundle({ journey: journey([step('literature', 'in_progress', { canComplete: true })]) }))
    render(<JourneyBar />)
    await userEvent.click(screen.getByRole('button', { name: /done/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Stage needs a selected paper')
    expect(store.refresh).not.toHaveBeenCalled()
  })

  it('renders nothing without journey data', () => {
    set(bundle())
    const { container } = render(<JourneyBar />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows Mark Clarify idea done only when the server permits completion', () => {
    const blocked = { ...journey([step('clarify', 'in_progress')]), current: 'clarify' as const }
    set(bundle({ journey: blocked }))
    const { rerender } = render(<JourneyBar />)
    expect(screen.queryByRole('button', { name: 'Mark “Clarify idea” done' })).toBeNull()
    set(bundle({ journey: { ...blocked, steps: [step('clarify', 'in_progress', { canComplete: true })] } }))
    rerender(<JourneyBar />)
    expect(screen.getByRole('button', { name: 'Mark “Clarify idea” done' })).toBeVisible()
  })

  it('offers no finish action once the journey is complete', () => {
    set(bundle({ journey: journey([step('clarify', 'completed'), step('literature', 'completed', { canComplete: true })]) }))
    render(<JourneyBar />)
    expect(screen.queryByRole('button', { name: /done/ })).toBeNull()
  })
})

describe('ProfilePanel', () => {
  const fields: ProfileField[] = [
    { key: 'domain', label: 'Field', hint: 'The research field.', value: 'Education', status: 'confirmed', source: 'user' },
    { key: 'target', label: 'Who', hint: 'The group you study.', value: '', status: 'missing', source: 'ai' },
    { key: 'constraints', label: 'Constraints', hint: 'Limits.', value: 'Public data; 3 months', status: 'tentative', source: 'ai' },
  ]
  const meta = (over: Partial<ProfileMeta> = {}): ProfileMeta => ({ version: 3, status: 'IN_PROGRESS', searchReady: false, canReview: true, canConfirm: false, blocking: [], lastReviewedVersion: null, ...over })

  it('uses the shared tool card style for Clarify while retaining statuses and editable fields', async () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel compact onAutomaticSearch={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Research profile', exact: true }).closest('section')).toBe(screen.getByRole('region', { name: 'Profile status' }))
    expect(screen.getByRole('region', { name: 'Profile status' })).toHaveClass('rounded-xl', 'border', 'p-4')
    expect(screen.getByRole('heading', { name: 'Research profile', exact: true })).toBeVisible()
    expect(screen.getByText('Missing')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Confirm & find papers' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Who' }))
    await userEvent.type(screen.getByLabelText('Who'), 'First-year students')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(client.setProfileField).toHaveBeenCalledWith('p1', 'target', 'First-year students')
  })

  it('shows who supplied a value and how sure the system is, and says so when nothing is provided', () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    expect(screen.getByText('Confirmed')).toBeInTheDocument()
    expect(screen.getByText('from You')).toBeInTheDocument()
    expect(screen.getByText('Missing')).toBeInTheDocument()
    expect(screen.getByText(/Not provided yet\. The group you study\./)).toBeInTheDocument()
    expect(screen.getByText('Tentative')).toBeInTheDocument()
  })

  it('lists what blocks confirming in plain words', () => {
    set(bundle({ profile: fields, profileMeta: meta({ blocking: ['MISSING:domain', 'UNCONFIRMED:target'] }) }))
    render(<ProfilePanel />)
    expect(screen.getByText('Field is still missing')).toBeInTheDocument()
    expect(screen.getByText('Who has not been confirmed by you yet')).toBeInTheDocument()
  })

  it('edits a field and saves it through the server', async () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit Who' }))
    await userEvent.type(screen.getByLabelText('Who'), 'First-year students')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(client.setProfileField).toHaveBeenCalledWith('p1', 'target', 'First-year students')
    await waitFor(() => expect(store.refresh).toHaveBeenCalled())
  })

  it('splits list fields on semicolons', async () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit Constraints' }))
    const box = screen.getByLabelText('Constraints')
    await userEvent.clear(box)
    await userEvent.type(box, 'Open data; ; 6 weeks')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(client.setProfileField).toHaveBeenCalledWith('p1', 'constraints', ['Open data', '6 weeks'])
  })

  it('refuses to save an empty value', async () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit Who' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Write something')
    expect(client.setProfileField).not.toHaveBeenCalled()
  })

  it('shows a server error and keeps the editor open', async () => {
    client.setProfileField.mockRejectedValueOnce(new Error('REVISION_CONFLICT: stale'))
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit Who' }))
    await userEvent.type(screen.getByLabelText('Who'), 'x')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('REVISION_CONFLICT')
    expect(screen.getByLabelText('Who')).toBeInTheDocument()
  })

  it('confirms the current profile directly when the server says it is ready', async () => {
    set(bundle({ profile: fields, profileMeta: meta({ canConfirm: true }) }))
    render(<ProfilePanel />)
    await userEvent.click(screen.getByRole('button', { name: 'Confirm profile' }))
    expect(client.confirmProfile).toHaveBeenCalledWith('p1', 3)
  })

  it('disables confirm while the server says the profile cannot be confirmed', () => {
    set(bundle({ profile: fields, profileMeta: meta({ canConfirm: false, lastReviewedVersion: 3 }) }))
    render(<ProfilePanel />)
    expect(screen.getByRole('button', { name: 'Confirm profile' })).toBeDisabled()
  })

  it('shows a confirmed profile without review or confirm buttons, and says confirming is not scientific proof', () => {
    set(bundle({ profile: fields, profileMeta: meta({ status: 'CLARIFIED' }) }))
    render(<ProfilePanel />)
    expect(within(screen.getByRole('region', { name: 'Profile status' })).getByText('Confirmed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Confirm profile|read this profile/ })).toBeNull()
  })

  it('states that confirming does not check the science', () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    expect(screen.getByText(/does not check the science/)).toBeInTheDocument()
  })

  it('keeps compact profile status, editing and versioned confirmation without the status dashboard', async () => {
    set(bundle({ profile: fields, profileMeta: meta({ canConfirm: true, lastReviewedVersion: 3 }), clarification: { pending: null, pendingTurn: null, searchQuery: 'education', keywords: { core: ['learning'], synonyms: [], optional: [] } } }))
    render(<ProfilePanel compact />)
    expect(screen.getByText('2/3 details filled in')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Profile field status' })).toBeNull()
    expect(screen.getByText('Tentative')).toBeVisible()
    expect(screen.getByText('learning')).not.toBeVisible()
    await userEvent.click(screen.getByText('Search keywords & query'))
    expect(screen.getByText('learning')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Who' }))
    await userEvent.type(screen.getByLabelText('Who'), 'First-year students')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(client.setProfileField).toHaveBeenCalledWith('p1', 'target', 'First-year students')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Confirm profile' }))
    expect(client.confirmProfile).toHaveBeenCalledWith('p1', 3)
  })
})

describe('ActivityPanel', () => {
  it('shows the steps of a run when asked', async () => {
    client.listAgentRuns.mockResolvedValue([{ id: 'r1', workflow: 'GAP_DISCOVERY', step: null, status: 'FAILED', iterations: 1, maxIterations: 5, startedAt: '2026-11-04T10:00:00Z', completedAt: null, stopReason: null, error: 'model timeout' }])
    client.getAgentSteps.mockResolvedValue([{ id: 'st1', name: 'LOAD_PAPERS', order: 1, status: 'COMPLETED', ms: 120, error: null }])
    set(bundle({ history: [] }))
    render(<ActivityPanel />)
    await userEvent.click(await screen.findByText(/Technical log/))
    await userEvent.click(await screen.findByText('Show steps'))
    expect(await screen.findByText('Load papers')).toBeVisible()
    expect(client.getAgentSteps).toHaveBeenCalledWith(expect.anything(), 'r1')
  })

  it('lists the AI runs above the timeline when the server has some', async () => {
    client.listAgentRuns.mockResolvedValue([{ id: 'r1', workflow: 'GAP_DISCOVERY', step: 'SYNTHESIS', status: 'COMPLETED', iterations: 2, maxIterations: 5, startedAt: '2026-11-04T10:00:00Z', completedAt: null, stopReason: null, error: null }])
    set(bundle({ history: [] }))
    render(<ActivityPanel />)
    const runs = await screen.findByRole('group', { name: 'Technical log' })
    expect(runs).not.toHaveAttribute('open')
    expect(runs).toHaveTextContent('Technical log · 1 AI run')
    await userEvent.click(within(runs).getByText(/Technical log/))
    expect(runs).toHaveAttribute('open')
    expect(within(runs).getByText('Gap search')).toBeVisible()
    expect(runs).toHaveTextContent('Finished')
    expect(runs).toHaveTextContent('2 of 5 attempts used')
  })

  it('lists events newest first with who did it', () => {
    set(bundle({
      history: [
        { id: 'a', at: '2026-11-04T09:00:00Z', actor: 'user', title: 'Selected a paper', stage: 'literature' },
        { id: 'b', at: '2026-11-04T11:00:00Z', actor: 'ai', title: 'Gaps generated', detail: '1 gap', stage: 'gaps' },
      ],
    }))
    render(<ActivityPanel />)
    const items = screen.getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Gaps generated')
    expect(items[0]).toHaveTextContent('AI')
    expect(items[0]).toHaveTextContent('1 gap')
    expect(items[1]).toHaveTextContent('Selected a paper')
    expect(items[1]).toHaveTextContent('You')
  })
})

describe('ResultsPanel', () => {
  it('contains its header and menu layers so they cannot cover the journey popup', () => {
    set(bundle())
    const { container } = render(<ResultsPanel tab="matrix" onTab={vi.fn()} onAsk={vi.fn()} />)
    expect(container.querySelector('.research-results')).toHaveClass('isolate')
  })

  const paper: Paper = { id: 'pa1', title: 'Tutoring study', authors: ['A'], year: 2024, venue: 'V', doi: null, url: '', citations: 0, relevance: 0, abstract: 'Abs', level: 'abstract_only', selection: 'selected', readStatus: 'unread', tags: [], note: 'my note' }
  const quote: Evidence = { id: 'e1', paperId: 'pa1', quote: 'Follow-up lasted two weeks.', location: 'Abstract', kind: 'limitation', verification: 'unchecked' }
  const cells = Object.fromEntries(['problem', 'objective', 'context', 'sample', 'methodology', 'dataset', 'metrics', 'findings', 'limitations', 'futureWork']
    .map((k) => [k, { value: null, origin: 'extracted' }])) as never
  const withMatrix = () => bundle({
    papers: [paper], evidence: [quote],
    analyses: [{ paperId: 'pa1', extractedAt: 't', cells: { ...(cells as object), limitations: { value: 'Two-week follow-up', origin: 'extracted', evidenceId: 'e1' } } as never }],
  })
  const renderTab = (tab: Parameters<typeof ResultsPanel>[0]['tab']) =>
    render(<MemoryRouter><ResultsPanel tab={tab} onTab={() => undefined} onAsk={() => undefined} /></MemoryRouter>)

  it('offers all six tabs', () => {
    set(bundle())
    renderTab('papers')
    expect(screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\d+$/, ''))).toEqual(['Profile', 'Papers', 'Compare', 'Gaps', 'Directions', 'Activity'])
  })

  it('opens the quote behind a matrix cell without review controls', async () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.queryByRole('complementary', { name: 'Source quote' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    const panel = screen.getByRole('complementary', { name: 'Source quote' })
    expect(within(panel).getByText(/Follow-up lasted two weeks/)).toBeInTheDocument()
    expect(within(panel).getByText('Location: Abstract')).toBeInTheDocument()
    expect(within(panel).getByText('Tutoring study')).toBeInTheDocument()
    expect(within(panel).queryByText('Not checked')).not.toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: /It (?:matches|does not match)/ })).not.toBeInTheDocument()
  })

  it('does not show a quote link for an empty cell', () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.getAllByRole('button', { name: /show source quote/ })).toHaveLength(1)
    // Four columns show by default (Methodology, Dataset, Main findings, Limitations); one of them is reported.
    expect(screen.getAllByText('Not reported')).toHaveLength(3)
  })

  it('shows the four key columns by default and leaves the rest to the user', async () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.getAllByRole('columnheader').slice(1).map((h) => h.textContent)).toEqual(
      ['Methodology', 'Dataset', 'Main findings', 'Limitations'])
    expect(screen.getByText(/Visible columns · 4\/10/)).toBeInTheDocument()
    await userEvent.click(screen.getByText(/Visible columns/))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Future work' }))
    expect(screen.getByRole('columnheader', { name: 'Future work' })).toBeInTheDocument()
  })

  it('keeps the chosen matrix columns for the project after a reload', async () => {
    const b = withMatrix()
    set(b)
    const { unmount } = renderTab('matrix')
    await userEvent.click(screen.getByText(/Visible columns/))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Future work' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Dataset' }))
    unmount()
    renderTab('matrix')
    expect(screen.getAllByRole('columnheader').slice(1).map((h) => h.textContent)).toEqual(
      ['Methodology', 'Main findings', 'Limitations', 'Future work'])
    localStorage.removeItem(`seapp.matrix-columns.${b.project.id}`)
  })

  it('closes the quote panel and shows how much of the matrix is filled in', async () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.getByLabelText('Comparison summary')).toHaveTextContent('10% fields reported')
    await userEvent.click(screen.getByText('About empty cells'))
    expect(screen.getByText(/1 of 10 fields extracted/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Close quote' }))
    expect(screen.queryByRole('complementary', { name: 'Source quote' })).toBeNull()
    expect(screen.getByRole('button', { name: /Two-week follow-up/ })).toHaveFocus()
  })

  it('says when a quote has no location instead of inventing one', async () => {
    const b = withMatrix()
    b.evidence = [{ ...quote, location: undefined }]
    set(b)
    renderTab('matrix')
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    expect(screen.getByText('No location was reported for this quote.')).toBeInTheDocument()
  })

  it('filters compared papers and clears an empty result', async () => {
    set(withMatrix())
    renderTab('matrix')
    await userEvent.type(screen.getByLabelText('Search compared papers'), 'absent')
    expect(screen.getByText(/No compared paper matches/)).toBeInTheDocument()
    expect(screen.queryByRole('rowheader', { name: /Tutoring study/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByRole('rowheader', { name: /Tutoring study/ })).toBeInTheDocument()
  })

  it('can hide matrix columns but always keeps at least one', async () => {
    set(withMatrix())
    renderTab('matrix')
    await userEvent.click(screen.getByText(/Visible columns/))
    for (const name of ['Methodology', 'Dataset', 'Main findings']) await userEvent.click(screen.getByRole('checkbox', { name }))
    expect(screen.getAllByRole('columnheader')).toHaveLength(2)
    expect(screen.getByRole('checkbox', { name: 'Limitations' })).toBeDisabled()
    expect(screen.getByRole('columnheader', { name: 'Limitations' })).toBeInTheDocument()
  })

  it('keeps ungrounded values out of the comparison table', () => {
    const b = withMatrix()
    b.analyses[0].cells.limitations.evidenceId = undefined
    set(b)
    renderTab('matrix')
    expect(screen.getByText('No source quote')).toBeInTheDocument()
    expect(screen.queryByText('Two-week follow-up')).toBeNull()
  })

  it('shows saved key findings below the table with the same navigable citations', async () => {
    const b = withMatrix()
    b.analyses[0].scope = 'ABSTRACT'
    const other = { ...quote, id: 'e2', quote: 'Two participants were lost to follow-up.', location: 'PDF p. 4' }
    b.evidence.push(other)
    b.analyses[0].cells.limitations.evidenceIds = [quote.id, other.id]
    b.messages = [{ id: 'report', role: 'agent' as const, text: 'Saved comparison', resultTab: 'matrix',
      keyFindings: '[E1]: #report-evidence-E1\n\n- The study had a short follow-up [E1].',
      evidenceReferences: [
        { label: 'E1', title: paper.title, quote: quote.quote, location: quote.location, evidenceId: quote.id },
        { label: 'E2', title: paper.title, quote: other.quote, location: other.location, evidenceId: other.id, url: 'https://example.org/paper.pdf' },
      ] }]
    set(b)
    renderTab('matrix')
    const table = screen.getByRole('table')
    const findings = screen.getByRole('region', { name: 'Key findings' })
    expect(table.compareDocumentPosition(findings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(table).getByText('Abstract only')).toBeVisible()
    expect(within(table).getAllByText('Not found in abstract')).toHaveLength(3)
    const citation = within(table).getByRole('button', { name: '[E2]' })
    await userEvent.click(citation)
    const popover = within(table).getByRole('complementary', { name: 'Source quote' })
    expect(popover).toHaveAttribute('popover')
    expect(within(popover).getByText(other.quote)).toBeVisible()
    expect(within(popover).getByRole('link', { name: 'Open source' })).toHaveAttribute('href', 'https://example.org/paper.pdf#page=4')
    await userEvent.click(within(popover).getByRole('button', { name: '[E1]' }))
    expect(within(popover).getByText(quote.quote)).toBeVisible()
    expect(within(popover).queryByText(other.quote)).toBeNull()
    await userEvent.keyboard('{Escape}')
    expect(popover).not.toBeInTheDocument()
    expect(citation).toHaveFocus()
    await userEvent.click(within(findings).getByRole('button', { name: '[E1]' }))
    expect(within(findings).getByText('Location: Abstract')).toBeVisible()
    expect(within(findings).getByText(quote.quote)).toBeVisible()
  })

  it('keeps the analysis action available before the first analysis and navigates without running M5', async () => {
    set(bundle({ papers: [paper] }))
    const onAsk = vi.fn()
    const onTab = vi.fn()
    const view = render(<ResultsPanel tab="matrix" onTab={onTab} onAsk={onAsk} />)
    expect(screen.getByText(/1 included paper is not compared yet/)).toBeInTheDocument()
    // Nothing compared yet: the gap search cannot start and says why
    expect(screen.getByRole('button', { name: 'Find gaps' })).toBeDisabled()
    expect(screen.getByText('Compare at least one paper before looking for gaps.')).toBeInTheDocument()
    expect(onAsk).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Compare included papers' }))
    expect(onAsk).toHaveBeenCalledWith('Compare methods')
    onAsk.mockClear()
    // With saved gaps the hand-off only opens Gaps
    set(bundle({ papers: [paper], gaps: [{ id: 'g1' }] as never }))
    view.rerender(<ResultsPanel tab="matrix" onTab={onTab} onAsk={onAsk} />)
    await userEvent.click(screen.getByRole('button', { name: /Go to Gaps/ }))
    expect(onTab).toHaveBeenCalledWith('gaps')
    expect(onAsk).not.toHaveBeenCalled()
  })

  it('reports unavailable matrix ranking and lets the user retry', async () => {
    set({ ...withMatrix(), loadErrors: { matrix: true } })
    renderTab('matrix')
    expect(screen.getByRole('alert')).toHaveTextContent('Paper ranking couldn’t be loaded')
    await userEvent.click(screen.getByRole('button', { name: 'Retry loading matrix' }))
    expect(store.refresh).toHaveBeenCalled()
  })

  it('lets the user set reading status, keep a note and remove a paper', async () => {
    set(bundle({ papers: [paper] }))
    renderTab('papers')
    await userEvent.click(screen.getByText('Notes and reading status'))
    await userEvent.click(screen.getByRole('button', { name: 'Reading' }))
    expect(store.updatePaper).toHaveBeenCalledWith('pa1', { readStatus: 'reading' })

    const note = screen.getByLabelText(/Your note/)
    expect(note).toHaveValue('my note')
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled()
    await userEvent.type(note, ' more')
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }))
    expect(client.saveNote).toHaveBeenCalledWith('p1', 'pa1', 'my note more')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(client.removePaper).not.toHaveBeenCalled()
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove paper' }))
    expect(client.removePaper).toHaveBeenCalledWith('p1', 'pa1')
  })

  it('does not remove a paper when the user cancels', async () => {
    set(bundle({ papers: [paper] }))
    renderTab('papers')
    await userEvent.click(screen.getByText('Notes and reading status'))
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(client.removePaper).not.toHaveBeenCalled()
  })

  it('shows a note that failed to save', async () => {
    client.saveNote.mockRejectedValueOnce(new Error('x'))
    set(bundle({ papers: [paper] }))
    renderTab('papers')
    await userEvent.click(screen.getByText('Notes and reading status'))
    await userEvent.type(screen.getByLabelText(/Your note/), '!')
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }))
    expect(await screen.findByText('Could not save, try again')).toBeInTheDocument()
  })

  it('offers an empty-state action for the profile and none for the activity log', () => {
    set(bundle())
    const a = renderTab('profile')
    expect(screen.getByRole('button', { name: 'Help me clarify my idea' })).toBeInTheDocument()
    a.unmount()
    renderTab('activity')
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Find|Help me|Show|Suggest/ })).toBeNull()
  })

  it('shows the profile fields even when none has a value yet', () => {
    set(bundle({ profile: [{ key: 'topic', label: 'Topic', hint: 'The subject.', value: '', status: 'missing', source: 'ai' }], profileMeta: null }))
    renderTab('profile')
    expect(screen.getByText('Topic')).toBeInTheDocument()
    expect(screen.queryByText('Nothing here yet')).toBeNull()
  })
})

describe('ChatPanel', () => {
  const renderChat = (onSend = vi.fn()) => {
    render(<MemoryRouter><ChatPanel onSend={onSend} /></MemoryRouter>)
    return onSend
  }

  const clarified = (over: Partial<ProjectBundle> = {}) => bundle({
    project: { ...bundle().project, originalIdea: 'Does AI tutoring help?', stages: [{ id: 'clarify', status: 'completed' }] }, ...over,
  })

  it('explains what happens next when there is no conversation yet, and starts it with the idea', async () => {
    set(bundle({ project: { ...bundle().project, originalIdea: 'Does AI tutoring help?' } }))
    const onSend = renderChat()
    expect(screen.getByText('Let’s sharpen your idea')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Start with my idea' }))
    expect(onSend).toHaveBeenCalledWith('Does AI tutoring help?')
  })

  it('does not show the empty state once there are messages', () => {
    set(clarified({ messages: [{ id: 'm1', role: 'agent', text: 'Who are the students?' }] }))
    renderChat()
    expect(screen.queryByText('Let’s sharpen your idea')).toBeNull()
    expect(screen.getByText('Who are the students?')).toBeInTheDocument()
  })

  it('keeps the message box reachable and sends with the arrow button', async () => {
    set(bundle({ messages: [{ id: 'm1', role: 'agent', text: 'Hi' }] }))
    const onSend = renderChat()
    await userEvent.type(screen.getByLabelText('Message'), 'University students')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('University students')
  })

  it('has no ⋯ menu (rename and delete are in the sidebar) and offers an outline once there is a paper to cite', () => {
    set(bundle())
    const { unmount } = render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Tutoring' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Project actions')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Write an outline' })).toBeNull()
    unmount()

    const paper: Paper = { id: 'a', title: 'Paper A', authors: [], year: 2024, venue: '', doi: null, url: '', citations: 0, relevance: 1, abstract: '', level: 'full_text', selection: 'selected', readStatus: 'unread', tags: [] }
    set(bundle({ papers: [paper] }))
    render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Write an outline' })).toBeVisible()
  })

  it('does not repeat the original idea under the project title', () => {
    const b = clarified()
    set(b)
    render(<MemoryRouter><ProjectHeader /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: b.project.title })).toBeInTheDocument()
    expect(screen.queryByText(b.project.originalIdea)).toBeNull()
    expect(b.project.originalIdea).toBe('Does AI tutoring help?')
  })

})

describe('GapsPanel and DirectionsPanel', () => {
  const gap = (id: string, title: string, status: import('../src/types').Gap['status'], extra: Partial<import('../src/types').Gap> = {}): import('../src/types').Gap => ({
    id, title, description: `${title} description`, type: 'Evaluation / Outcome', status, reasoning: `Why ${id}`,
    links: [{ evidenceId: 'e1', relation: 'supporting', explanation: 'stated', claimKind: 'explicit_limitation' }],
    relatedPaperIds: ['pa1'], checks: [{ id: 'c1', label: 'Is there a six-month study?', result: 'pending', detail: '' }],
    counterSearches: [], knownLimitations: ['Only one paper'], questions: ['Does it last six months?'], iterations: { used: 1, max: 1 }, updatedAt: 't', ...extra,
  })
  const quote: Evidence = { id: 'e1', paperId: 'pa1', quote: 'Follow-up lasted two weeks.', kind: 'limitation', verification: 'unchecked' }
  const paper: Paper = { id: 'pa1', title: 'Tutoring study', authors: [], year: 2024, venue: '', doi: null, url: '', citations: 0, relevance: 0, abstract: '', level: 'abstract_only', selection: 'selected', readStatus: 'unread', tags: [] }
  const withGaps = () => bundle({
    papers: [paper], evidence: [quote],
    gaps: [gap('g1', 'No long-term data', 'candidate'), gap('g2', 'Missing populations', 'evidence_supported', { links: [], checks: [], questions: [] }), gap('g3', 'Already studied', 'refuted')],
  })
  const renderGaps = (wide: boolean) => render(<MemoryRouter><ResultsPanel tab="gaps" onTab={() => undefined} onAsk={() => undefined} wide={wide} /></MemoryRouter>)

  it('counts gaps by what you decided and says they are only candidates', () => {
    set(withGaps())
    renderGaps(false)
    const filters = screen.getByRole('group', { name: 'Show gaps' })
    expect(within(filters).getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(filters).getByRole('button', { name: 'To review 1' })).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: 'Supported 1' })).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: 'Not supported 1' })).toBeInTheDocument()
    expect(screen.queryByText('Still to review')).toBeNull()
    expect(screen.getByText(/candidates, not confirmed gaps/)).toBeInTheDocument()
  })

  it('opens the first gap with its quote, the paper it came from and what is still to check', () => {
    set(withGaps())
    renderGaps(false)
    const detail = screen.getByRole('region', { name: /Details: No long-term data/ })
    expect(within(detail).getByText(/Follow-up lasted two weeks/)).toBeInTheDocument()
    expect(within(detail).getByText('Tutoring study')).toBeInTheDocument()
    expect(within(detail).getByText('Supports')).toBeInTheDocument()
    expect(within(detail).getByText('Author-stated limitation')).toBeInTheDocument()
    expect(within(detail).getByText('Is there a six-month study?')).toBeInTheDocument()
    expect(within(detail).getByText('Does it last six months?')).toBeInTheDocument()
  })

  it('switches the detail when another gap is picked, and records the user verdict', async () => {
    set(withGaps())
    renderGaps(true)
    await userEvent.click(screen.getByRole('button', { name: /Missing populations/ }))
    const detail = screen.getByRole('region', { name: /Details: Missing populations/ })
    await userEvent.click(within(detail).getByRole('button', { name: 'Not supported' }))
    expect(store.reviewGap).toHaveBeenCalledWith('g2', 'refuted')
  })

  it('in the narrow layout the detail sits under the picked gap and collapses on a second click', async () => {
    set(withGaps())
    renderGaps(false)
    expect(screen.getAllByRole('region', { name: /Details:/ })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: /No long-term data/ }))
    expect(screen.queryByRole('region', { name: /Details:/ })).toBeNull()
  })

  it('marks the chosen direction and says directions are not scored', async () => {
    const d = (id: string, title: string, selection: 'proposed' | 'selected'): import('../src/types').Direction => ({
      id, gapId: 'g1', rank: 1, title, problemStatement: 'Does it last?', researchQuestion: 'Does it last?', rationale: 'Because', method: 'Cohort',
      resources: [], contribution: '', counterEvidence: [], uncertainties: [], novelty: { value: 0, rationale: '' }, feasibility: { value: 0, rationale: '' },
      impact: { value: 0, rationale: '' }, feasibilityFactors: [], selection, assessed: false,
    })
    set(bundle({ gaps: [gap('g1', 'No long-term data', 'candidate')], directions: [d('d1', 'Six-month study', 'selected'), d('d2', 'Replicate abroad', 'proposed')] }))
    render(<MemoryRouter><ResultsPanel tab="directions" onTab={() => undefined} onAsk={() => undefined} /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Chosen' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByText(/Not scored yet/)).toHaveLength(2)
    expect(screen.getAllByText('From gap: No long-term data')).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Choose this' }))
    expect(store.setDirection).toHaveBeenCalledWith('d2', 'selected')
  })

  it('shows unassessed directions as an inline table and keeps selection behind expanded details', async () => {
    set(bundle({ directions: [{
      id: 'd1', gapId: 'g1', rank: 1, title: 'Six-month study', problemStatement: '', researchQuestion: 'Does it last?', rationale: '', method: '',
      resources: [], contribution: '', counterEvidence: [], uncertainties: [], novelty: { value: 0, rationale: '' }, feasibility: { value: null, rationale: '' }, impact: { value: 0, rationale: '' }, feasibilityFactors: [], selection: 'proposed', assessed: false,
    }] }))
    render(<ChatResults tab="directions" onAsk={vi.fn()} onNavigate={vi.fn()} />)
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getAllByRole('cell', { name: 'Not assessed' })).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Choose this' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'View details: Six-month study' }))
    expect(screen.getByText('Does it last?')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Choose this' }))
    expect(store.setDirection).toHaveBeenCalledWith('d1', 'selected')
  })

  it('expands to the whole width and back', async () => {
    set(withGaps())
    const toggle = vi.fn()
    render(<MemoryRouter><ResultsPanel tab="gaps" onTab={() => undefined} onAsk={() => undefined} wide={false} onToggleWide={toggle} /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: /Expand/ }))
    expect(toggle).toHaveBeenCalled()
  })

  it('filters gaps by type and search and resets both', async () => {
    const b = withGaps()
    b.gaps[1].type = 'Population'
    set(b)
    renderGaps(true)
    await userEvent.selectOptions(screen.getByLabelText('Gap type'), 'Population')
    expect(screen.getByRole('list', { name: 'Candidate gaps' }).children).toHaveLength(1)
    await userEvent.type(screen.getByLabelText('Search gaps'), 'absent')
    expect(screen.getByText('No gap in this group.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByRole('list', { name: 'Candidate gaps' }).children).toHaveLength(3)
  })

  it('shows the verification brief for the selected gap', async () => {
    const b = withGaps()
    b.gaps[1].claimOrigin = 'system_inference'
    b.gaps[1].verificationBrief = {
      claim: 'Rural settings are underrepresented', scope: { problem: 'Retention', population: 'Rural students', dataset: null },
      assumptions: [{ id: 'a1', statement: 'Existing samples are urban' }],
      refutationCriteria: [{ questionId: 'q1', observation: 'A rural multi-site study exists', effect: 'REFUTE', scopeMatch: 'Same intervention' }],
    }
    set(b)
    renderGaps(true)
    await userEvent.click(screen.getByRole('button', { name: /Missing populations/ }))
    expect(screen.getByText(/AI-inferred opportunity/)).toBeInTheDocument()
    expect(screen.getByText('Rural students')).toBeInTheDocument()
    expect(screen.getByText('Existing samples are urban')).toBeInTheDocument()
    expect(screen.getByText('A rural multi-site study exists')).toBeInTheDocument()
  })

  it('shows a failed gap review and can retry without changing the selected gap', async () => {
    store.reviewGap.mockRejectedValueOnce(new Error('Could not save verdict')).mockResolvedValueOnce(undefined)
    set(withGaps())
    renderGaps(true)
    await userEvent.click(screen.getByRole('button', { name: 'Not supported' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save verdict')
    await userEvent.click(screen.getByRole('button', { name: 'Not supported' }))
    expect(await screen.findByText('Gap review saved.')).toBeInTheDocument()
    expect(store.reviewGap).toHaveBeenLastCalledWith('g1', 'refuted')
  })

  it('separates evidence by its relation', () => {
    const b = withGaps()
    b.gaps[0].links.push({ evidenceId: 'e2', relation: 'contradicting', explanation: 'A longer study exists', claimKind: 'system_inference' })
    b.evidence.push({ ...quote, id: 'e2', quote: 'A six-month follow-up was reported.' })
    set(b)
    renderGaps(true)
    expect(screen.getByText('Supports · 1 quotes')).toBeInTheDocument()
    expect(screen.getByText('Contradicts · 1 quotes')).toBeInTheDocument()
    expect(screen.getByText(/A six-month follow-up was reported/)).toBeInTheDocument()
  })

  it('does not call a failed gap load an empty project and offers retry', async () => {
    set(bundle({ loadErrors: { gaps: true } }))
    renderGaps(false)
    expect(screen.getByRole('alert')).toHaveTextContent('Research gaps could not be loaded')
    expect(screen.queryByText(/No research gaps yet/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Retry loading gaps' }))
    expect(store.refresh).toHaveBeenCalled()
  })
})

describe('filters and actions on the tabs', () => {
  const g = (id: string, title: string, status: import('../src/types').Gap['status']): import('../src/types').Gap => ({
    id, title, description: '', type: 'Context', status, reasoning: '', links: [], relatedPaperIds: [], checks: [], counterSearches: [],
    knownLimitations: [], questions: [], iterations: { used: 1, max: 1 }, updatedAt: `2026-11-0${id.slice(1)}T10:00:00Z`,
  })
  const pp = (id: string, title: string, selection: Paper['selection']): Paper => ({
    id, title, authors: ['A. Author'], year: 2024, venue: 'Journal', doi: null, url: '', citations: 0, relevance: 0, abstract: '', level: 'abstract_only', selection, readStatus: 'unread', tags: [],
  })
  const view = (tab: Parameters<typeof ResultsPanel>[0]['tab'], onAsk = vi.fn()) => {
    render(<MemoryRouter><ResultsPanel tab={tab} onTab={() => undefined} onAsk={onAsk} /></MemoryRouter>)
    return onAsk
  }

  it('narrows the gap list by what you decided, with counts on each choice', async () => {
    set(bundle({ gaps: [g('g1', 'Open one', 'candidate'), g('g2', 'Backed one', 'evidence_supported'), g('g3', 'Dropped one', 'refuted')] }))
    view('gaps')
    expect(screen.getByRole('button', { name: /^All 3/ })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: /^Not supported 1/ }))
    expect(screen.getByRole('list', { name: 'Candidate gaps' }).querySelectorAll('li')).toHaveLength(1)
    expect(screen.getByText('Dropped one', { selector: 'span' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^To review 1/ }))
    expect(screen.getByText('Open one', { selector: 'span' })).toBeInTheDocument()
  })

  it('sorts gaps by title', async () => {
    set(bundle({ gaps: [g('g1', 'Zebra', 'candidate'), g('g2', 'Apple', 'candidate')] }))
    view('gaps')
    const order = () => within(screen.getByRole('list', { name: 'Candidate gaps' })).getAllByRole('button').map((b) => b.textContent)
    expect(order()[0]).toContain('Apple') // newest first: g2 is newer
    await userEvent.selectOptions(screen.getByLabelText('Sort'), 'title')
    expect(order()[0]).toContain('Apple')
    await userEvent.selectOptions(screen.getByLabelText('Sort'), 'new')
    expect(order()[0]).toContain('Apple')
  })

  it('filters papers by decision and by a search term, and says when none match', async () => {
    set(bundle({
      papers: [pp('a', 'Tutoring study', 'selected'), pp('b', 'Sleep and memory', 'excluded'), pp('c', 'Pair programming', 'candidate')],
      clarification: { searchQuery: null, keywords: { core: ['pair', 'zzz'], synonyms: [], optional: [] } } as never,
    }))
    const onAsk = view('papers')
    expect(screen.queryByRole('button', { name: /^Exclude/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Not selected' }))
    const list = () => within(screen.getByRole('list', { name: 'Papers' }))
    expect(list().getByText('Sleep and memory')).toBeInTheDocument()
    expect(list().queryByText('Tutoring study')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'All 3', exact: true }))
    await userEvent.click(screen.getByText('Profile search context'))
    await userEvent.click(screen.getByRole('button', { name: 'pair', exact: true }))
    expect(list().getByText('Pair programming')).toBeInTheDocument()
    expect(list().queryByText('Tutoring study')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'zzz', exact: true }))
    expect(screen.getByText('No paper matches.')).toBeInTheDocument()
    expect(onAsk).not.toHaveBeenCalled()
    const search = screen.getByRole('searchbox', { name: 'Search papers' })
    await userEvent.clear(search)
    await userEvent.type(search, 'web agent evaluation{Enter}')
    expect(client.searchOpenAlexPapers).toHaveBeenCalledWith(expect.anything(), 'web agent evaluation', undefined)
  })

  it('a keyword chip finds papers by their abstract and tags, not only the title', async () => {
    const withText = { ...pp('a', 'Tutoring study', 'candidate'), abstract: 'We study hallucination in clinical notes.', tags: ['Clinical NLP'] }
    set(bundle({ papers: [withText, pp('b', 'Sleep and memory', 'candidate')], clarification: { searchQuery: null, keywords: { core: ['hallucination'], synonyms: [], optional: [] }, pending: null, pendingTurn: null } as never }))
    view('papers')
    await userEvent.click(screen.getByText('Profile search context'))
    await userEvent.click(screen.getByRole('button', { name: /hallucination/ }))
    const list = within(screen.getByRole('list', { name: 'Papers' }))
    expect(list.getByText('Tutoring study')).toBeInTheDocument()
    expect(list.queryByText('Sleep and memory')).toBeNull()
  })

  it('adds a paper by hand and refreshes', async () => {
    set(bundle({ papers: [pp('a', 'Tutoring study', 'selected')] }))
    view('papers')
    await userEvent.click(screen.getByText('Add a paper by hand'))
    await userEvent.type(screen.getByLabelText(/^Title/), 'My own paper')
    await userEvent.type(screen.getByLabelText(/^Authors/), 'A. One; B. Two')
    await userEvent.type(screen.getByLabelText('Year'), '2023')
    await userEvent.click(screen.getByRole('button', { name: 'Add paper' }))
    await waitFor(() => expect(client.addPaperManually).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ title: 'My own paper', year: 2023, authors: ['A. One', 'B. Two'] })))
    expect(store.refresh).toHaveBeenCalled()
  })

  it('rejects a year that is not four digits before calling the server', async () => {
    set(bundle({ papers: [pp('a', 'Tutoring study', 'selected')] }))
    view('papers')
    await userEvent.click(screen.getByText('Add a paper by hand'))
    await userEvent.type(screen.getByLabelText(/^Title/), 'X')
    await userEvent.type(screen.getByLabelText('Year'), '23')
    await userEvent.click(screen.getByRole('button', { name: 'Add paper' }))
    expect(screen.getByRole('alert')).toHaveTextContent('four-digit')
    expect(client.addPaperManually).not.toHaveBeenCalled()
  })

  it('opens an earlier search without linking its papers or submitting another search', async () => {
    const run = { provider: 'openalex', status: 'COMPLETED', resultCount: 1, error: null }
    client.listSearches.mockResolvedValue([
      { ...run, id: 's2', query: 'ehr rag', createdAt: '2026-11-05T10:00:00Z' },
      { ...run, id: 's1', query: 'tutoring', createdAt: '2026-11-04T10:00:00Z' },
    ])
    client.getSearchStage.mockImplementation(async (id: string) => ({
      papers: id === 's2' ? [pp('b', 'Archived paper', 'candidate')] : [pp('a', 'Tutoring study', 'selected')],
    }))
    set(bundle({ papers: [pp('a', 'Tutoring study', 'selected')] }))
    view('papers')
    await userEvent.click(await screen.findByText(/Earlier searches/))
    await userEvent.click(screen.getByRole('button', { name: /ehr rag/ }))
    expect(await screen.findByText('Archived paper')).toBeVisible()
    expect(screen.getByRole('searchbox', { name: 'Search papers' })).toHaveValue('ehr rag')
    expect(client.getSearchStage).toHaveBeenCalledWith('s2', 'RANKED')
    expect(client.searchOpenAlexPapers).not.toHaveBeenCalled()
  })

  it('submits the profile seed to the Papers search without asking the assistant', async () => {
    set(bundle({ papers: [pp('a', 'Tutoring study', 'selected')], gaps: [g('g1', 'Open one', 'candidate')], analyses: [{ paperId: 'a', extractedAt: 't', cells: {} as never }] }))
    const onAsk = view('papers')
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search papers' }), 'literature topic')
    await userEvent.click(screen.getByRole('button', { name: 'Search OpenAlex', exact: true }))
    expect(client.searchOpenAlexPapers).toHaveBeenCalledTimes(1)
    expect(onAsk).not.toHaveBeenCalled()
  })

  it('asks for gaps again from the gaps tab', async () => {
    set(bundle({ gaps: [g('g1', 'Open one', 'candidate')] }))
    const onAsk = view('gaps')
    await userEvent.click(screen.getByRole('button', { name: 'Look for gaps again' }))
    expect(onAsk).toHaveBeenCalledWith('Show research gaps')
  })
})
