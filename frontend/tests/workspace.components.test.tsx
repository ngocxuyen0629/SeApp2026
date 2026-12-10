// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Direction, Evidence, Journey, Paper, ProfileField, ProfileMeta, ProjectBundle } from '../src/types'

const client = vi.hoisted(() => ({
  advanceStage: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(), confirmProfile: vi.fn(),
  verifyEvidence: vi.fn(), removePaper: vi.fn(), renameProject: vi.fn(), deleteProject: vi.fn(),
  listAgentRuns: vi.fn(), listSearches: vi.fn(), getAgentSteps: vi.fn(),
  searchOpenAlexPapers: vi.fn(), getSearchStage: vi.fn(),
  toSearchPaper: (paper: Paper) => paper,
  listPaperPdfs: vi.fn(), getSearchBenchmarkEvidence: vi.fn(), uploadPaperPdf: vi.fn(), analyzePaper: vi.fn(),
  loadMissingEvidence: vi.fn().mockResolvedValue([]),
  describeError: (e: unknown) => (e instanceof Error ? e.message : 'failed'),
}))
vi.mock('../src/api/client', () => client)

const store = vi.hoisted(() => ({ bundle: null as unknown, refresh: vi.fn(), updatePaper: vi.fn(), setDirection: vi.fn() }))
vi.mock('../src/store/project', () => ({
  useProject: () => ({ status: 'ready', bundle: store.bundle, thinking: false, ...store }),
}))

import { ActivityPanel } from '../src/features/workspace/ActivityPanel'
import { JourneyBar } from '../src/features/workspace/JourneyBar'
import { ProfilePanel } from '../src/features/workspace/ProfilePanel'
import { MatrixPanel } from '../src/features/workspace/MatrixPanel'
import { PapersPanel } from '../src/features/workspace/PapersPanel'
import { GapsPanel } from '../src/features/workspace/GapsPanel'
import { DirectionsPanel } from '../src/features/workspace/DirectionsPanel'
import { ChatPanel } from '../src/features/workspace/ChatPanel'
import { ChatResults } from '../src/features/workspace/ChatResults'
import { ProjectHeader } from '../src/features/workspace/ProjectHeader'
import { OutlineModal } from '../src/features/workspace/OutlineModal'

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

it('hides outline options by default and protects edited drafts when changing them', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  try {
    render(<OutlineModal bundle={bundle()} onClose={() => undefined} />)
    expect(screen.getByRole('dialog', { name: 'Write an outline' }).parentElement?.parentElement).toBe(document.body)
    expect(screen.getByText('Options').parentElement).not.toHaveAttribute('open')
    await userEvent.click(screen.getByText('Options'))
    expect(screen.queryByRole('tablist', { name: 'Document type' })).toBeNull()
    expect(screen.getByLabelText('Citations')).toHaveValue('ieee')
    expect(screen.getByLabelText('Depth')).toHaveValue('deep')
    await userEvent.click(screen.getByRole('button', { name: 'Edit Markdown' }))
    const editor = screen.getByLabelText('Outline in Markdown')
    await userEvent.clear(editor)
    await userEvent.type(editor, 'My draft')
    await userEvent.selectOptions(screen.getByLabelText('Citations'), 'bibtex')
    expect(confirm).toHaveBeenCalled()
    expect(editor).toHaveValue('My draft')
    expect(screen.getByLabelText('Citations')).toHaveValue('ieee')
  } finally {
    confirm.mockRestore()
  }
})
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

  it.each([
    ['literature', 'understand', 'matrix'],
    ['understand', 'gaps', 'gaps'],
    ['gaps', 'validate', 'gaps'],
    ['validate', 'direction', 'directions'],
    ['direction', 'direction', 'overview'],
  ] as const)('opens the server’s next view after completing %s', async (current, next, tab) => {
    const onNavigate = vi.fn()
    set(bundle({ journey: { ...journey([step(current, 'in_progress', { canComplete: true })]), current } }))
    client.advanceStage.mockResolvedValueOnce({
      ...journey([step(current, 'completed'), ...(current !== next ? [step(next, 'in_progress')] : [])]),
      current: next,
    })
    render(<JourneyBar onNavigate={onNavigate} />)
    await userEvent.click(screen.getByRole('button', { name: /Mark .+ done/ }))
    expect(client.advanceStage).toHaveBeenCalledWith('p1', current)
    expect(store.refresh).toHaveBeenCalled()
    expect(onNavigate).toHaveBeenCalledWith(tab)
  })

  it('shows the server refusal and does not refresh', async () => {
    const onNavigate = vi.fn()
    client.advanceStage.mockRejectedValueOnce(new Error('Stage needs a selected paper'))
    set(bundle({ journey: journey([step('literature', 'in_progress', { canComplete: true })]) }))
    render(<JourneyBar onNavigate={onNavigate} />)
    await userEvent.click(screen.getByRole('button', { name: /done/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Stage needs a selected paper')
    expect(store.refresh).not.toHaveBeenCalled()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('renders nothing without journey data', () => {
    set(bundle())
    const { container } = render(<JourneyBar />)
    expect(container).toBeEmptyDOMElement()
  })

  it('does not offer Mark Clarify idea done for a draft even if the journey permits it', () => {
    const blocked = { ...journey([step('clarify', 'in_progress')]), current: 'clarify' as const }
    set(bundle({ journey: blocked }))
    const { rerender } = render(<JourneyBar />)
    expect(screen.queryByRole('button', { name: 'Mark “Clarify idea” done' })).toBeNull()
    const permitted = { ...blocked, steps: [step('clarify', 'in_progress', { canComplete: true })] }
    // The server permits completion but the research profile is still empty: no finish action yet.
    set(bundle({ journey: permitted }))
    rerender(<JourneyBar />)
    expect(screen.queryByRole('button', { name: 'Mark “Clarify idea” done' })).toBeNull()
    const draft = { version: 1, status: 'IN_PROGRESS', searchReady: false, canReview: false, canConfirm: false, blocking: ['MISSING:domain'], lastReviewedVersion: null }
    set(bundle({ journey: permitted, profileMeta: draft }))
    rerender(<JourneyBar />)
    expect(screen.queryByRole('button', { name: 'Mark “Clarify idea” done' })).toBeNull()
    set(bundle({ journey: permitted, profileMeta: { ...draft, status: 'CLARIFIED' } }))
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

  it('groups the Clarify header and fields in one panel while retaining statuses and editing', async () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel compact onAutomaticSearch={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Research profile', exact: true }).closest('section')).toBe(screen.getByRole('region', { name: 'Profile status' }))
    const panel = screen.getByRole('region', { name: 'Profile status' }).parentElement
    expect(panel).toContainElement(screen.getByRole('list', { name: 'Profile details' }))
    expect(screen.getByRole('heading', { name: 'Research profile', exact: true })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Who' })).toBeVisible()
    expect(screen.queryByText('Missing')).toBeNull()
    expect(screen.getByRole('button', { name: 'Confirm & find papers' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Who' }))
    await userEvent.type(screen.getByLabelText('Who'), 'First-year students')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(client.setProfileField).toHaveBeenCalledWith('p1', 'target', 'First-year students')
  })

  it('shows statuses and AI provenance, with field hints only in the editor', async () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    expect(screen.getByText('Confirmed')).toBeInTheDocument()
    expect(screen.queryByText('from You')).not.toBeInTheDocument()
    expect(screen.getByText('from AI')).toBeInTheDocument()
    expect(screen.queryByText('Missing')).toBeNull()
    expect(screen.queryByText('The group you study.')).not.toBeInTheDocument()
    expect(screen.getByText('Tentative')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Who' }))
    expect(screen.getByRole('textbox', { name: 'Who' })).toHaveAccessibleDescription('The group you study.')
  })

  it('counts each requirement once and reveals blockers only when opened', async () => {
    set(bundle({ profile: fields, profileMeta: meta({ blocking: ['MISSING:domain', 'UNCONFIRMED:domain', 'UNCONFIRMED:target|context'] }) }))
    const { container: toolbar } = render(<div />)
    render(<ProfilePanel confirmationToolbar={toolbar} />)
    expect(within(toolbar).queryByRole('button', { name: 'Mark as done' })).toBeNull()
    const requirements = screen.getByText('2/4 requirements met')
    expect(screen.getByText('Add Field')).not.toBeVisible()
    await userEvent.click(requirements)
    expect(screen.getByText('Add Field')).toBeVisible()
    expect(screen.queryByText('Confirm Field')).toBeNull()
    expect(screen.getByText('Confirm Who or Setting')).toBeVisible()
    await userEvent.click(requirements)
    expect(screen.getByText('Add Field')).not.toBeVisible()
  })

  it('shows a suggested topic once and opens the editor only through Edit', async () => {
    set(bundle({ profile: [{ key: 'topic', label: 'Topic', value: 'AI in education', status: 'inferred', source: 'ai' }], profileMeta: meta() }))
    render(<ProfilePanel compact />)
    const details = within(screen.getByRole('list', { name: 'Profile details' }))
    expect(details.getByText('Suggested by AI')).toBeVisible()
    expect(details.queryByText('from AI')).toBeNull()
    await userEvent.click(details.getByText('AI in education'))
    expect(details.queryByRole('textbox')).toBeNull()
    await userEvent.click(details.getByRole('button', { name: 'Edit Topic' }))
    expect(details.getByRole('textbox', { name: 'Topic' })).toHaveValue('AI in education')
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

  it.each(['Mark as done', 'Confirm profile'])('opens Papers from %s when the journey already advanced', async (action) => {
    const onGoTo = vi.fn()
    const { container: toolbar } = render(<div />)
    set(bundle({
      journey: { current: 'literature', steps: [], hint: '', percent: 17 },
      profileMeta: meta({ canConfirm: true }),
    }))
    render(<ProfilePanel onGoTo={onGoTo} confirmationToolbar={toolbar} />)
    expect(within(toolbar).getByRole('button', { name: 'Mark as done' })).toBeEnabled()
    expect(within(screen.getByRole('region', { name: 'Profile status' })).getByRole('button', { name: 'Confirm profile' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: action }))
    expect(client.confirmProfile).toHaveBeenCalledExactlyOnceWith('p1', 3)
    expect(onGoTo).toHaveBeenCalledWith('papers')
  })

  it('disables confirm while the server says the profile cannot be confirmed', () => {
    set(bundle({ profile: fields, profileMeta: meta({ canConfirm: false, lastReviewedVersion: 3 }) }))
    render(<ProfilePanel />)
    expect(screen.getByRole('button', { name: 'Confirm profile' })).toBeDisabled()
  })

  it('shows both profile confirmation and individual field statuses in the compact view', () => {
    set(bundle({ profile: fields, profileMeta: meta({ status: 'CLARIFIED' }) }))
    render(<ProfilePanel compact />)
    expect(within(screen.getByRole('region', { name: 'Profile status' })).getByText('Confirmed')).toBeVisible()
    const details = within(screen.getByRole('list', { name: 'Profile details' }))
    expect(details.getByText('Confirmed')).toBeVisible()
    expect(details.queryByText('Missing')).toBeNull()
    expect(screen.queryByRole('button', { name: /Confirm profile|read this profile/ })).toBeNull()
  })

  it('shows only actionable blockers, even when the profile has open questions', async () => {
    set(bundle({ profile: fields, profileMeta: meta({ blocking: ['MISSING:target|context'], openQuestions: ['Which group will you study?'] }) }))
    render(<ProfilePanel compact />)
    await userEvent.click(screen.getByText('3/4 requirements met'))
    expect(screen.getByText('Add Who or Setting')).toBeVisible()
    expect(screen.queryByText('Which group will you study?')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm profile' })).toBeDisabled()
  })

  it('keeps compact profile status, editing and versioned confirmation without the status dashboard', async () => {
    set(bundle({ profile: fields, profileMeta: meta({ canConfirm: true, lastReviewedVersion: 3 }), clarification: { pending: null, pendingTurn: null, searchQuery: 'education', keywords: { core: ['learning'], synonyms: [], optional: [] } } }))
    render(<ProfilePanel compact />)
    expect(screen.getByText('4/4 requirements met')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Profile field status' })).toBeNull()
    expect(screen.getByText('Tentative')).toBeVisible()
    expect(screen.getByText('learning')).toBeVisible()
    await userEvent.click(screen.getByText('Search terms'))
    expect(screen.getByText('learning')).not.toBeVisible()
    await userEvent.click(screen.getByText('Search terms'))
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

describe('Workspace panels', () => {
  const paper: Paper = { id: 'pa1', title: 'Tutoring study', authors: ['A'], year: 2024, venue: 'V', doi: null, url: '', citations: 0, abstract: 'Abs', level: 'abstract_only', selection: 'selected', readStatus: 'unread', tags: [], note: 'my note' }
  const quote: Evidence = { id: 'e1', paperId: 'pa1', quote: 'Follow-up lasted two weeks.', location: 'Abstract', kind: 'limitation', verification: 'unchecked' }
  const cells = Object.fromEntries(['problem', 'objective', 'context', 'sample', 'methodology', 'dataset', 'metrics', 'findings', 'limitations', 'futureWork']
    .map((k) => [k, { value: null, origin: 'extracted' }])) as never
  const withMatrix = () => bundle({
    papers: [paper], evidence: [quote],
    analyses: [{ paperId: 'pa1', extractedAt: 't', cells: { ...(cells as object), limitations: { value: 'Two-week follow-up', origin: 'extracted', evidenceId: 'e1' } } as never }],
  })
  const renderTab = (tab: 'matrix' | 'profile' | 'papers') => render(<MemoryRouter>{tab === 'matrix'
    ? <MatrixPanel onAsk={vi.fn()} /> : tab === 'profile' ? <ProfilePanel /> : <PapersPanel onAsk={vi.fn()} />}
  </MemoryRouter>)

  it('opens the quote behind a matrix cell without review controls', async () => {
    const b = withMatrix()
    set({ ...b, papers: [{ ...paper, rank: 1 }] })
    renderTab('matrix')
    expect(screen.queryByRole('complementary', { name: 'Source quote' })).toBeNull()
    expect(screen.queryByText('Select a value to see its quote.')).not.toBeInTheDocument()
    expect(screen.getByRole('rowheader', { name: /Tutoring study/ })).not.toHaveTextContent(/#\d/)
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    const panel = screen.getByRole('complementary', { name: 'Source quote' })
    expect(within(panel).getByText(/Follow-up lasted two weeks/)).toBeInTheDocument()
    expect(within(panel).getByText('Location: Abstract')).toBeInTheDocument()
    expect(within(panel).getByText('Tutoring study')).toBeInTheDocument()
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
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Close quote' }))
    expect(screen.queryByRole('complementary', { name: 'Source quote' })).toBeNull()
  })

  it('says when a quote has no location instead of inventing one', async () => {
    const b = withMatrix()
    b.evidence = [{ ...quote, location: undefined }]
    set(b)
    renderTab('matrix')
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    expect(screen.getByText('No location was reported for this quote.')).toBeInTheDocument()
  })

  it('shows all compared papers and keeps quotes in their corresponding cells', async () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.queryByLabelText('Search compared papers')).toBeNull()
    expect(screen.queryByLabelText('Paper filter')).toBeNull()
    expect(screen.getByRole('rowheader', { name: /Tutoring study/ })).toBeInTheDocument()
    expect(screen.queryByText(/^Source quotes ·/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    expect(await screen.findByText('Follow-up lasted two weeks.')).toBeVisible()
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

  it('keeps extracted values without attached quotes out of the table', () => {
    const b = withMatrix()
    b.analyses[0].cells.limitations.evidenceId = undefined
    set(b)
    renderTab('matrix')
    expect(screen.getByText('No source quote')).toBeVisible()
    expect(screen.queryByText('Two-week follow-up')).not.toBeInTheDocument()
  })

  it('shows saved key findings and opens the same source in the table and summary', async () => {
    const b = withMatrix()
    b.analyses[0].scope = 'ABSTRACT'
    b.comparison = {
      keyFindings: '- The study had a short follow-up [E1].',
      evidenceReferences: [{ label: 'E1', title: paper.title, evidenceId: quote.id, quote: quote.quote, location: quote.location }],
    }
    set(b)
    renderTab('matrix')
    const table = screen.getByRole('table')
    expect(within(table).getByText('Abstract only')).toBeVisible()
    expect(within(table).getAllByText('Not found in abstract')).toHaveLength(3)
    await userEvent.click(within(table).getByRole('button', { name: '[E1]' }))
    expect(within(screen.getByRole('complementary', { name: 'Source quote' })).getByText(quote.quote)).toBeVisible()
    await userEvent.keyboard('{Escape}')
    const findings = screen.getByRole('region', { name: 'Comparison summary' })
    await userEvent.click(within(findings).getByRole('button', { name: '[E1]' }))
    expect(within(findings).getByText(quote.quote)).toBeVisible()
  })

  it('adds a PDF to the abstract-only row and analyzes only that paper', async () => {
    const b = withMatrix()
    b.analyses[0].scope = 'ABSTRACT'
    set(b)
    client.uploadPaperPdf.mockResolvedValue({ uploadId: 'upload', paperId: paper.id, title: paper.title })
    client.analyzePaper.mockResolvedValue({ analysisScope: 'FULL_TEXT' })
    const file = new File(['%PDF-'], 'paper.pdf', { type: 'application/pdf' })
    renderTab('matrix')
    await userEvent.click(screen.getByRole('button', { name: `Add PDF to ${paper.title}` }))
    await userEvent.upload(screen.getByLabelText('PDF to attach'), file)
    expect(await screen.findByText(/using the full text/)).toBeVisible()
    expect(client.uploadPaperPdf).toHaveBeenCalledWith(b.project.id, file, undefined, paper.id)
    expect(client.analyzePaper).toHaveBeenCalledExactlyOnceWith(b.project.id, paper.id, expect.any(Function))
    expect(store.refresh).toHaveBeenCalled()
  })

  it('keeps the analysis action available before the first analysis and navigates without running M5', async () => {
    set(bundle({ papers: [paper] }))
    const onAsk = vi.fn()
    const onTab = vi.fn()
    const view = render(<ChatResults tab="matrix" onNavigate={onTab} onAsk={onAsk} />)
    expect(screen.getByText('1 included paper awaiting comparison.')).toBeInTheDocument()
    // Nothing compared yet: the gap search cannot start and says why
    expect(screen.getByRole('button', { name: 'Find gaps' })).toBeDisabled()
    expect(screen.getByText('Compare at least one paper before looking for gaps.')).toBeInTheDocument()
    expect(onAsk).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Compare included papers' }))
    expect(onAsk).toHaveBeenCalledWith('Compare methods')
    expect(screen.queryByRole('checkbox', { name: /read pdf tables/i })).not.toBeInTheDocument()
    onAsk.mockClear()
    // With saved gaps the hand-off only opens Gaps
    set(bundle({ papers: [paper], gaps: [{ id: 'g1' }] as never }))
    view.rerender(<ChatResults tab="matrix" onNavigate={onTab} onAsk={onAsk} />)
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

  it('lets the user remove a paper from its card after confirming', async () => {
    set(bundle({ papers: [paper] }))
    renderTab('papers')
    expect(screen.queryByText('Notes and reading status')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: `Remove ${paper.title} from the project` }))
    expect(client.removePaper).not.toHaveBeenCalled()
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove paper' }))
    expect(client.removePaper).toHaveBeenCalledWith('p1', 'pa1')
  })

  it('does not remove a paper when the user cancels', async () => {
    set(bundle({ papers: [paper] }))
    renderTab('papers')
    await userEvent.click(screen.getByRole('button', { name: `Remove ${paper.title} from the project` }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(client.removePaper).not.toHaveBeenCalled()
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

  it('shows brief guidance and starts the conversation with the idea', async () => {
    set(bundle({ project: { ...bundle().project, originalIdea: 'Does AI tutoring help?' } }))
    const onSend = renderChat()
    expect(screen.getByText('You can answer “I’m not sure.”')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Start with my idea' }))
    expect(onSend).toHaveBeenCalledWith('Does AI tutoring help?')
  })

  it('does not show the empty state once there are messages', () => {
    set(clarified({ messages: [{ id: 'm1', role: 'agent', text: 'Who are the students?' }] }))
    renderChat()
    expect(screen.queryByRole('button', { name: 'Start with my idea' })).toBeNull()
    expect(screen.getByText('Who are the students?')).toBeInTheDocument()
  })

  it('keeps the message box reachable and sends with the arrow button', async () => {
    set(bundle({ messages: [{ id: 'm1', role: 'agent', text: 'Hi' }] }))
    const onSend = renderChat()
    await userEvent.type(screen.getByLabelText('Message'), 'University students')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('University students')
  })

  it('keeps the project heading without a toolbar outline action', () => {
    set(bundle())
    const { unmount } = render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Tutoring' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Project actions')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Write an outline' })).toBeNull()
    unmount()

    const paper: Paper = { id: 'a', title: 'Paper A', authors: [], year: 2024, venue: '', doi: null, url: '', citations: 0, abstract: '', level: 'full_text', selection: 'selected', readStatus: 'unread', tags: [] }
    set(bundle({ papers: [paper] }))
    render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: 'Write an outline' })).toBeNull()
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
  const paper: Paper = { id: 'pa1', title: 'Tutoring study', authors: [], year: 2024, venue: '', doi: null, url: '', citations: 0, abstract: '', level: 'abstract_only', selection: 'selected', readStatus: 'unread', tags: [] }
  const withGaps = () => bundle({
    papers: [paper], evidence: [quote],
    gaps: [gap('g1', 'No long-term data', 'candidate'), gap('g2', 'Missing populations', 'evidence_supported', { links: [], checks: [], questions: [] }), gap('g3', 'Already studied', 'refuted')],
  })
  const renderGaps = (wide: boolean) => render(<MemoryRouter><GapsPanel wide={wide} onAsk={() => undefined} /></MemoryRouter>)

  it('counts gaps by what you decided and marks unreviewed candidates', () => {
    set(withGaps())
    renderGaps(false)
    const filters = screen.getByRole('group', { name: 'Show gaps' })
    expect(within(filters).getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(filters).getByRole('button', { name: 'To review 1' })).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: 'Supported 1' })).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: 'Not supported 1' })).toBeInTheDocument()
    expect(screen.queryByText('Still to review')).toBeNull()
    expect(screen.getByText('Candidate')).toBeVisible()
  })

  it('opens the source quote from its inline assessment in the selected gap', async () => {
    set(withGaps())
    renderGaps(false)
    const detail = screen.getByRole('region', { name: /Details: No long-term data/ })
    const evidence = within(detail).getByRole('region', { name: 'Linked evidence' })
    expect(within(detail).getByText('Author-stated limitation')).toBeInTheDocument()
    expect(within(detail).getByText('Is there a six-month study?')).toBeInTheDocument()
    expect(within(detail).getByText('Does it last six months?')).toBeInTheDocument()
    const compared = within(evidence).getByText(/Compared papers/)
    expect(compared.closest('details')).not.toHaveAttribute('open')
    await userEvent.click(compared)
    expect(within(evidence).getByText('Tutoring study')).toBeVisible()
    expect(within(evidence).getByText('stated', { exact: true })).toBeVisible()
    await userEvent.click(within(evidence).getByRole('button', { name: '[E1]' }))
    const card = within(evidence).getByRole('region', { name: 'Evidence [E1]' })
    expect(within(card).getByText('Follow-up lasted two weeks.')).toBeVisible()
  })

  it('switches gap details without offering manual verdicts', async () => {
    set(withGaps())
    renderGaps(true)
    await userEvent.click(screen.getByRole('button', { name: /Missing populations/ }))
    const detail = screen.getByRole('region', { name: /Details: Missing populations/ })
    expect(within(detail).getByRole('button', { name: 'Validate this gap' })).toBeVisible()
    expect(within(detail).queryByRole('button', { name: /^(Not )?Supported$/ })).not.toBeInTheDocument()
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
    render(<MemoryRouter><DirectionsPanel onNavigate={() => undefined} /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Chosen' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByText('No AI assessment available.')).toHaveLength(2)
    expect(screen.getAllByText('From gap: No long-term data')).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Choose this' }))
    expect(store.setDirection).toHaveBeenCalledWith('d2', 'selected')
  })

  it('opens each direction directly under its row and keeps secondary details collapsed', async () => {
    const direction: Direction = {
      id: 'd1', gapId: 'g1', rank: 1, title: 'Six-month study', problemStatement: '', researchQuestion: 'Does it last?', rationale: '', method: 'Follow one cohort.',
      resources: [], contribution: '', counterEvidence: [], uncertainties: ['Attrition may bias results.'], novelty: { value: 0, rationale: '' }, feasibility: { value: null, rationale: '' }, impact: { value: 0, rationale: '' }, feasibilityFactors: [], selection: 'proposed', assessed: false,
    }
    set(bundle({ directions: [direction, { ...direction, id: 'd2', title: 'Replicate abroad' }] }))
    render(<ChatResults tab="directions" onAsk={vi.fn()} onNavigate={vi.fn()} />)
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.queryByText('Not assessed')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Choose this' })).toBeNull()
    const first = screen.getByRole('button', { name: 'View details: Six-month study' })
    const second = screen.getByRole('button', { name: 'View details: Replicate abroad' })
    await userEvent.click(first)
    const detail = screen.getByRole('region', { name: 'Details: Six-month study' })
    expect(first.closest('tr')?.nextElementSibling).toContainElement(detail)
    expect(detail).toHaveFocus()
    expect(screen.getByText('Does it last?')).toBeVisible()
    expect(screen.getByText('Follow one cohort.')).toBeVisible()
    expect(screen.getByText('No AI assessment available.')).toBeVisible()
    expect(screen.getByText('Attrition may bias results.')).not.toBeVisible()
    await userEvent.click(screen.getByText('Research details and limitations'))
    expect(screen.getByText('Attrition may bias results.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Choose this' }))
    expect(store.setDirection).toHaveBeenCalledWith('d1', 'selected')
    await userEvent.click(second)
    expect(detail.closest('.workspace-detail-expand')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByRole('region', { name: 'Details: Six-month study' })).toBeNull()
    await waitFor(() => expect(detail).not.toBeInTheDocument())
    await userEvent.click(second)
    expect(screen.queryByRole('region', { name: 'Details: Replicate abroad' })).not.toBeInTheDocument()
  })

  it('filters gaps by type and status and resets both', async () => {
    const b = withGaps()
    b.gaps[1].type = 'Population'
    set(b)
    renderGaps(true)
    await userEvent.selectOptions(screen.getByLabelText('Gap type'), 'Population')
    expect(screen.getByRole('list', { name: 'Candidate gaps' }).children).toHaveLength(1)
    await userEvent.click(within(screen.getByRole('group', { name: 'Show gaps' })).getByRole('button', { name: 'To review 1' }))
    expect(screen.getByText('No gaps match these filters.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByRole('list', { name: 'Candidate gaps' }).children).toHaveLength(3)
  })

  it('shows the verification brief for the selected gap', async () => {
    const b = withGaps()
    b.gaps[1].claimOrigin = 'system_inference'
    b.gaps[1].verificationBrief = {
      claim: 'Rural settings are **underrepresented**', scope: { problem: 'Retention', population: 'Rural students', dataset: null },
      assumptions: [{ id: 'a1', statement: 'Existing samples are **urban**' }],
      refutationCriteria: [{ questionId: 'q1', observation: 'A **rural multi-site study** exists', effect: 'REFUTE', scopeMatch: 'Same intervention' }],
    }
    set(b)
    renderGaps(true)
    await userEvent.click(screen.getByRole('button', { name: /Missing populations/ }))
    expect(screen.getByText(/AI-inferred opportunity/)).toBeInTheDocument()
    expect(screen.getByText('underrepresented', { selector: 'strong' })).toBeVisible()
    await userEvent.click(screen.getByText('Research details and limitations'))
    expect(screen.getByText('Rural students')).toBeInTheDocument()
    expect(screen.getByText('urban', { selector: 'strong' })).toBeVisible()
    await userEvent.click(screen.getByText('Gap discovery checklist'))
    expect(screen.getByText('rural multi-site study', { selector: 'strong' })).toBeVisible()
  })

  it('groups excerpts by paper and opens the quote linked to each claim', async () => {
    const b = withGaps()
    b.gaps[0].links.push(
      { ...b.gaps[0].links[0], evidenceId: 'e2' },
      { evidenceId: 'e3', relation: 'contradicting', explanation: 'A longer study exists', claimKind: 'system_inference' },
    )
    b.evidence.push(
      { ...quote, id: 'e2', quote: 'No later outcomes were recorded.' },
      { ...quote, id: 'e3', quote: 'A six-month follow-up was reported.' },
    )
    set(b)
    renderGaps(true)
    expect(screen.queryByRole('heading', { name: /Supports|Contradicts/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByText(/Compared papers/))
    expect(screen.getAllByText('Supports this claim', { exact: true })).toHaveLength(2)
    expect(screen.getByText('Tutoring study')).toBeVisible()
    const contradictRow = screen.getByText('Challenges this claim', { exact: true }).closest('li')!
    await userEvent.click(within(contradictRow).getByRole('button', { name: '[E3]' }))
    expect(within(contradictRow).getByText('A six-month follow-up was reported.')).toBeVisible()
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
    id, title, authors: ['A. Author'], year: 2024, venue: 'Journal', doi: null, url: '', citations: 0, abstract: '', level: 'abstract_only', selection, readStatus: 'unread', tags: [],
  })
  const view = (tab: 'gaps' | 'papers', onAsk = vi.fn()) => {
    render(<MemoryRouter>{tab === 'gaps' ? <GapsPanel wide={false} onAsk={onAsk} /> : <PapersPanel onAsk={onAsk} />}</MemoryRouter>)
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
    set(bundle({ gaps: [g('g1', 'Apple', 'candidate'), g('g2', 'Zebra', 'candidate')] }))
    view('gaps')
    const order = () => within(screen.getByRole('list', { name: 'Candidate gaps' })).getAllByRole('button').map((b) => b.textContent)
    const sort = screen.getByRole('combobox', { name: 'Sort gaps' })
    expect(order()[0]).toContain('Zebra') // newest first: g2 is newer
    await userEvent.selectOptions(sort, 'title')
    expect(order()[0]).toContain('Apple')
    await userEvent.selectOptions(sort, 'new')
    expect(order()[0]).toContain('Zebra')
  })

  it('filters papers by comparison selection and supports a new search without secondary forms', async () => {
    set(bundle({
      papers: [pp('a', 'Tutoring study', 'selected'), pp('b', 'Sleep and memory', 'excluded'), pp('c', 'Pair programming', 'candidate')],
      clarification: { searchQuery: null, keywords: { core: ['pair', 'zzz'], synonyms: [], optional: [] } } as never,
    }))
    const onAsk = view('papers')
    expect(screen.queryByRole('button', { name: /^Exclude/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Profile search context')).toBeNull()
    expect(screen.queryByText('Add a paper by hand')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Not selected' }))
    const list = () => within(screen.getByRole('list', { name: 'Papers' }))
    expect(list().getByText('Sleep and memory')).toBeInTheDocument()
    expect(list().queryByText('Tutoring study')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'All 3', exact: true }))
    expect(list().getByText('Pair programming')).toBeInTheDocument()
    expect(list().getByText('Tutoring study')).toBeInTheDocument()
    expect(onAsk).not.toHaveBeenCalled()
    const search = screen.getByRole('searchbox', { name: 'Search papers' })
    await userEvent.clear(search)
    await userEvent.type(search, 'web agent evaluation{Enter}')
    expect(client.searchOpenAlexPapers).toHaveBeenCalledWith(expect.anything(), 'web agent evaluation', undefined)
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
