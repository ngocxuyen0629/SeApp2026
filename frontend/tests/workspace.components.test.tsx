// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Evidence, Journey, Paper, ProfileField, ProfileMeta, ProjectBundle } from '../src/types'

const client = vi.hoisted(() => ({
  advanceStage: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(), confirmProfile: vi.fn(),
  verifyEvidence: vi.fn(), saveNote: vi.fn(), removePaper: vi.fn(), renameProject: vi.fn(), deleteProject: vi.fn(),
  listAgentRuns: vi.fn(), listSearches: vi.fn(), addSearchResults: vi.fn(), addPaperManually: vi.fn(), getAgentSteps: vi.fn(),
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
  Object.values(client).forEach((f) => typeof f === 'function' && 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockResolvedValue(undefined))
  store.refresh.mockResolvedValue(undefined)
  client.listAgentRuns.mockResolvedValue([])
  client.listSearches.mockResolvedValue([])
  client.getAgentSteps.mockResolvedValue([])
})

describe('JourneyBar', () => {
  const journey = (steps: Journey['steps'], hint = 'Pick papers'): Journey => ({ current: 'literature', percent: 17, hint, steps })

  it('starts collapsed and reveals each step with its status when requested', async () => {
    set(bundle({ journey: journey([step('clarify', 'completed'), step('literature', 'in_progress'), step('understand', 'not_started')]) }))
    render(<JourneyBar />)
    expect(screen.getByRole('region', { name: 'Research journey' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Research journey' })).not.toBeVisible()
    expect(screen.getByLabelText('17 percent complete')).toHaveTextContent('1/3 steps done')
    await userEvent.click(screen.getByLabelText('View progress'))
    expect(screen.getByRole('list', { name: 'Research journey' })).toBeVisible()
    expect(screen.getByText('Clarify').closest('li')).toHaveTextContent(/done/i)
    expect(within(screen.getByRole('list', { name: 'Research journey' })).getByText('Find papers').closest('li')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByText('Understand').closest('li')).toHaveTextContent(/waiting/i)
    expect(screen.getByText('Understand')).toHaveClass('text-ink-soft')
    expect(screen.getByText('Clarify').closest('li')?.querySelector('svg')?.parentElement).toHaveClass('text-ok')
    expect(screen.getByLabelText('17 percent complete')).toBeInTheDocument()
  })

  it('reveals the next-action hint only on expansion and offers no completion button before eligibility', async () => {
    // the server's own text is Vietnamese with raw stage names; it must not reach the screen
    set(bundle({ journey: journey([step('literature', 'in_progress', { blockedReason: 'Chặng LITERATURE_DISCOVERY yêu cầu có ít nhất 1 bài báo' })], 'Hãy tìm bài báo') }))
    render(<JourneyBar />)
    expect(screen.getByText('Find papers and include at least one you want to use.')).not.toBeVisible()
    await userEvent.click(screen.getByLabelText('View progress'))
    expect(screen.getByText('Find papers and include at least one you want to use.')).toBeVisible()
    expect(screen.queryByText(/LITERATURE_DISCOVERY|Hãy/)).toBeNull()
    expect(screen.queryByRole('button', { name: /done/ })).toBeNull()
  })

  it('lets the user finish a step the server says is complete, then refreshes', async () => {
    set(bundle({ journey: journey([step('literature', 'in_progress', { canComplete: true })]) }))
    render(<JourneyBar />)
    expect(screen.getByRole('button', { name: /Mark “Find papers” done/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /Mark “Find papers” done/ }).closest('details')).toBeNull()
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
    expect(screen.getByRole('list', { name: 'Research journey' })).not.toBeVisible()
    expect(screen.getByRole('alert').closest('details')).toBeNull()
    expect(store.refresh).not.toHaveBeenCalled()
  })

  it('renders nothing without journey data', () => {
    set(bundle())
    const { container } = render(<JourneyBar />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows Mark Clarify done outside the popup only when the server permits completion', () => {
    const blocked = { ...journey([step('clarify', 'in_progress')]), current: 'clarify' as const }
    set(bundle({ journey: blocked }))
    const { rerender } = render(<JourneyBar />)
    expect(screen.queryByRole('button', { name: 'Mark “Clarify” done' })).toBeNull()
    set(bundle({ journey: { ...blocked, steps: [step('clarify', 'in_progress', { canComplete: true })] } }))
    rerender(<JourneyBar />)
    expect(screen.getByRole('button', { name: 'Mark “Clarify” done' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Mark “Clarify” done' }).closest('details')).toBeNull()
  })

  it('keeps step navigation in the expanded view and can collapse again', async () => {
    set(bundle({ journey: journey([step('clarify', 'completed'), step('literature', 'in_progress'), step('understand', 'not_started')]) }))
    const navigate = vi.fn()
    render(<JourneyBar onNavigate={navigate} />)
    await userEvent.click(screen.getByLabelText('View progress'))
    await userEvent.click(screen.getByRole('button', { name: 'Understand: waiting' }))
    expect(navigate).toHaveBeenCalledWith('matrix')
    expect(screen.getByRole('button', { name: 'Understand: waiting' })).not.toBeVisible()
    expect(screen.getByLabelText('View progress')).toHaveFocus()
    await userEvent.click(screen.getByLabelText('View progress'))
    await userEvent.click(screen.getByLabelText('View progress'))
    expect(screen.getByRole('button', { name: 'Understand: waiting' })).not.toBeVisible()
  })

  it('opens an out-of-flow popup and dismisses it on Escape or outside pointer', async () => {
    set(bundle({ journey: journey([step('literature', 'in_progress')]) }))
    render(<><JourneyBar /><button type="button">Outside</button></>)
    const trigger = screen.getByLabelText('View progress')
    await userEvent.click(trigger)
    const steps = screen.getByRole('region', { name: 'Journey steps' })
    expect(steps.parentElement).toHaveClass('absolute', 'top-full')
    expect(steps.firstElementChild).toHaveClass('p-2')
    expect(steps).toBeVisible()
    await userEvent.keyboard('{Escape}')
    expect(steps).not.toBeVisible()
    expect(trigger).toHaveFocus()
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('button', { name: 'Outside' }))
    expect(steps).not.toBeVisible()
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus()
  })

  it('reports a completed journey without a redundant finish action', () => {
    set(bundle({ journey: journey([step('clarify', 'completed'), step('literature', 'completed')]) }))
    render(<JourneyBar />)
    expect(screen.getByText('Research complete')).toBeVisible()
    expect(screen.getByLabelText('17 percent complete')).toHaveTextContent('2/2 steps done')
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

  it('uses the shared tool card style for Understand while retaining statuses and editable fields', async () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel compact />)
    expect(screen.getByRole('heading', { name: 'Understand', exact: true }).closest('header')).toHaveClass('rounded-xl', 'border', 'p-4')
    expect(screen.getByRole('region', { name: 'Profile status' })).toHaveClass('rounded-xl', 'border', 'p-4')
    expect(screen.getByRole('heading', { name: 'Problem profile' })).toBeVisible()
    expect(screen.getByText('Missing')).toBeVisible()
    expect(screen.getByRole('button', { name: 'I have read this profile' })).toBeVisible()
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

  it('offers review first, and confirm only after that version was reviewed', async () => {
    set(bundle({ profile: fields, profileMeta: meta({ canConfirm: true }) }))
    const { rerender } = render(<ProfilePanel />)
    await userEvent.click(screen.getByRole('button', { name: 'I have read this profile' }))
    expect(client.reviewProfile).toHaveBeenCalledWith('p1', 3)
    expect(screen.queryByRole('button', { name: 'Confirm profile' })).toBeNull()

    set(bundle({ profile: fields, profileMeta: meta({ canConfirm: true, lastReviewedVersion: 3 }) }))
    rerender(<ProfilePanel />)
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
    expect(screen.getByText('Confirmed by you')).toBeInTheDocument()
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
    expect(screen.getByText('2/3 details')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Profile field status' })).toBeNull()
    expect(screen.getByText('Tentative')).toBeVisible()
    expect(screen.getByText('learning')).not.toBeVisible()
    await userEvent.click(screen.getByText('Search terms & query'))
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
    await userEvent.click(await screen.findByText('Show steps'))
    expect(await screen.findByText('load papers')).toBeInTheDocument()
    expect(client.getAgentSteps).toHaveBeenCalledWith(expect.anything(), 'r1')
  })

  it('lists the AI runs above the timeline when the server has some', async () => {
    client.listAgentRuns.mockResolvedValue([{ id: 'r1', workflow: 'GAP_DISCOVERY', step: 'SYNTHESIS', status: 'COMPLETED', iterations: 2, maxIterations: 5, startedAt: '2026-11-04T10:00:00Z', completedAt: null, stopReason: null, error: null }])
    set(bundle({ history: [] }))
    render(<ActivityPanel />)
    const runs = await screen.findByRole('region', { name: 'AI runs' })
    expect(runs).toHaveTextContent('gap discovery')
    expect(runs).toHaveTextContent('completed')
    expect(runs).toHaveTextContent('2/5 iterations')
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

  it('opens the quote behind a matrix cell and lets the user mark it verified', async () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.queryByRole('complementary', { name: 'Source quote' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    const panel = screen.getByRole('complementary', { name: 'Source quote' })
    expect(within(panel).getByText(/Follow-up lasted two weeks/)).toBeInTheDocument()
    expect(within(panel).getByText('Location: Abstract')).toBeInTheDocument()
    expect(within(panel).getByText('Tutoring study')).toBeInTheDocument()
    expect(within(panel).getByText('Not checked')).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'It matches' }))
    expect(client.verifyEvidence).toHaveBeenCalledWith('p1', 'e1', 'verified')
    await waitFor(() => expect(store.refresh).toHaveBeenCalled())
  })

  it('can reject a quote that does not match the source', async () => {
    set(withMatrix())
    renderTab('matrix')
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    await userEvent.click(screen.getByRole('button', { name: 'It does not match' }))
    expect(client.verifyEvidence).toHaveBeenCalledWith('p1', 'e1', 'rejected')
  })

  it('does not show a quote link for an empty cell', () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.getAllByRole('button', { name: /show source quote/ })).toHaveLength(1)
    expect(screen.getAllByText('Not reported').length).toBeGreaterThan(5)
  })

  it('closes the quote panel and shows how much of the matrix is filled in', async () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.getByLabelText('Comparison summary')).toHaveTextContent('10% fields reported')
    await userEvent.click(screen.getByText('Missing fields details'))
    expect(screen.getByText(/1 of 10 cells reported · 9 not reported/)).toBeVisible()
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
    const checks = screen.getAllByRole('checkbox')
    for (const checkbox of checks.slice(0, -1)) await userEvent.click(checkbox)
    expect(screen.getAllByRole('columnheader')).toHaveLength(2)
    expect(checks.at(-1)).toBeDisabled()
    expect(screen.getByRole('columnheader', { name: 'Future work' })).toBeInTheDocument()
  })

  it('shows extracted values without attached quotes without inventing evidence', async () => {
    const b = withMatrix()
    b.analyses[0].cells.limitations.evidenceId = undefined
    set(b)
    renderTab('matrix')
    await userEvent.click(screen.getByRole('button', { name: /show extracted detail/ }))
    expect(screen.getByText(/No source quote is attached/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'It matches' })).toBeNull()
  })

  it('reports failed evidence writes and allows retry', async () => {
    client.verifyEvidence.mockRejectedValueOnce(new Error('Could not save quote'))
    set(withMatrix())
    renderTab('matrix')
    await userEvent.click(screen.getByRole('button', { name: /Two-week follow-up/ }))
    await userEvent.click(screen.getByRole('button', { name: 'It matches' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save quote')
    await userEvent.click(screen.getByRole('button', { name: 'It matches' }))
    expect(await screen.findByText('Quote review saved.')).toBeInTheDocument()
  })

  it('keeps the analysis action available before the first analysis and navigates without running M5', async () => {
    set(bundle({ papers: [paper] }))
    const onAsk = vi.fn()
    const onTab = vi.fn()
    render(<ResultsPanel tab="matrix" onTab={onTab} onAsk={onAsk} />)
    expect(screen.getByText(/1 included paper has not been analysed/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Explore research gaps' }))
    expect(onTab).toHaveBeenCalledWith('gaps')
    expect(onAsk).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Compare included papers' }))
    expect(onAsk).toHaveBeenCalledWith('Compare methods')
  })

  it('reports unavailable matrix ranking and lets the user retry', async () => {
    set({ ...withMatrix(), loadErrors: { matrix: true } })
    renderTab('matrix')
    expect(screen.getByRole('alert')).toHaveTextContent('Matrix ranking could not be loaded')
    await userEvent.click(screen.getByRole('button', { name: 'Retry loading matrix' }))
    expect(store.refresh).toHaveBeenCalled()
  })

  it('lets the user set reading status, keep a note and remove a paper', async () => {
    set(bundle({ papers: [paper] }))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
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

    await userEvent.click(screen.getByRole('button', { name: /Remove/ }))
    expect(client.removePaper).toHaveBeenCalledWith('p1', 'pa1')
  })

  it('does not remove a paper when the user cancels', async () => {
    set(bundle({ papers: [paper] }))
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    renderTab('papers')
    await userEvent.click(screen.getByText('Notes and reading status'))
    await userEvent.click(screen.getByRole('button', { name: /Remove/ }))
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
    set(clarified({ messages: [{ id: 'm1', role: 'agent', text: 'Hi' }] }))
    const onSend = renderChat()
    await userEvent.type(screen.getByLabelText('Message'), 'University students')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('University students')
  })

  it('renames the project from the header and deletes only after confirming', async () => {
    set(bundle())
    render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Tutoring' })).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Project actions'))
    await userEvent.click(screen.getByRole('button', { name: 'Rename project' }))
    const box = screen.getByLabelText('Project title')
    await userEvent.clear(box)
    await userEvent.type(box, 'New name{Enter}')
    expect(client.renameProject).toHaveBeenCalledWith('p1', 'New name')

    vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    await waitFor(() => expect(screen.queryByLabelText('Project title')).toBeNull())
    await userEvent.click(screen.getByLabelText('Project actions'))
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    expect(client.deleteProject).not.toHaveBeenCalled()
  })

  it('does not repeat the original idea under the project title', () => {
    const b = clarified()
    set(b)
    render(<MemoryRouter><ProjectHeader /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: b.project.title })).toBeInTheDocument()
    expect(screen.queryByText(b.project.originalIdea)).toBeNull()
    expect(b.project.originalIdea).toBe('Does AI tutoring help?')
  })

  it('keeps rename errors and the draft in the actions popup', async () => {
    client.renameProject.mockRejectedValueOnce(new Error('Could not rename project'))
    set(bundle())
    render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    await userEvent.click(screen.getByLabelText('Project actions'))
    await userEvent.click(screen.getByRole('button', { name: 'Rename project' }))
    await userEvent.clear(screen.getByLabelText('Project title'))
    await userEvent.type(screen.getByLabelText('Project title'), 'Revised title')
    await userEvent.click(screen.getByRole('button', { name: 'Save title' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not rename project')
    expect(screen.getByLabelText('Project title')).toHaveValue('Revised title')
  })

  it('closes project actions on Escape and restores focus to the trigger', async () => {
    set(bundle())
    render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    const trigger = screen.getByLabelText('Project actions')
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('button', { name: 'Rename project' }))
    await userEvent.keyboard('{Escape}')
    expect(trigger.closest('details')).not.toHaveAttribute('open')
    expect(trigger).toHaveFocus()
  })

  it('still confirms deletion and displays a failed deletion', async () => {
    client.deleteProject.mockRejectedValueOnce(new Error('Could not delete project'))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    set(bundle())
    render(<MemoryRouter><div id="project-actions" /><ProjectHeader /></MemoryRouter>)
    await userEvent.click(screen.getByLabelText('Project actions'))
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('papers, gaps and history'))
    expect(client.deleteProject).toHaveBeenCalledWith('p1')
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete project')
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
    expect(within(filters).getByRole('button', { name: 'Evidence supports 1' })).toBeInTheDocument()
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
    await userEvent.click(screen.getByRole('button', { name: 'Six-month study' }))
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
    set(bundle({ papers: [pp('a', 'Tutoring study', 'selected'), pp('b', 'Sleep and memory', 'excluded'), pp('c', 'Pair programming', 'candidate')] }))
    view('papers')
    await userEvent.click(screen.getByRole('button', { name: /^Excluded 1/ }))
    const list = () => within(screen.getByRole('list', { name: 'Papers' }))
    expect(list().getByText('Sleep and memory')).toBeInTheDocument()
    expect(list().queryByText('Tutoring study')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^All 3/ }))
    await userEvent.type(screen.getByLabelText('Search papers'), 'pair')
    expect(list().getByText('Pair programming')).toBeInTheDocument()
    expect(list().queryByText('Tutoring study')).toBeNull()
    await userEvent.clear(screen.getByLabelText('Search papers'))
    await userEvent.type(screen.getByLabelText('Search papers'), 'zzz')
    expect(screen.getByText('No paper matches.')).toBeInTheDocument()
  })

  it('a keyword chip finds papers by their abstract and tags, not only the title', async () => {
    const withText = { ...pp('a', 'Tutoring study', 'candidate'), abstract: 'We study hallucination in clinical notes.', tags: ['Clinical NLP'] }
    set(bundle({ papers: [withText, pp('b', 'Sleep and memory', 'candidate')], clarification: { searchQuery: null, keywords: { core: ['hallucination'], synonyms: [], optional: [] }, pending: null, pendingTurn: null } as never }))
    view('papers')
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

  it('lists earlier searches and brings in the papers that are new', async () => {
    client.listSearches.mockResolvedValue([{ id: 's1', provider: 'OPENALEX', query: 'ehr rag', status: 'COMPLETED', resultCount: 5, createdAt: '2026-11-04T10:00:00Z', error: null }])
    client.addSearchResults.mockResolvedValue(3)
    set(bundle({ papers: [pp('a', 'Tutoring study', 'selected')] }))
    view('papers')
    await userEvent.click(await screen.findByText(/Earlier searches/))
    await userEvent.click(screen.getByRole('button', { name: 'Add its papers' }))
    expect(client.addSearchResults).toHaveBeenCalledWith(expect.anything(), 's1', ['a'])
    expect(await screen.findByText('Added 3 papers.')).toBeInTheDocument()
  })

  it('has one main action per tab that asks the assistant', async () => {
    set(bundle({ papers: [pp('a', 'Tutoring study', 'selected')], gaps: [g('g1', 'Open one', 'candidate')], analyses: [{ paperId: 'a', extractedAt: 't', cells: {} as never }] }))
    const onAsk = view('papers')
    await userEvent.click(screen.getByRole('button', { name: 'Find more papers' }))
    expect(onAsk).toHaveBeenCalledWith('Find papers')
  })

  it('asks for gaps again from the gaps tab', async () => {
    set(bundle({ gaps: [g('g1', 'Open one', 'candidate')] }))
    const onAsk = view('gaps')
    await userEvent.click(screen.getByRole('button', { name: 'Look for gaps again' }))
    expect(onAsk).toHaveBeenCalledWith('Show research gaps')
  })
})
