// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Evidence, Journey, Paper, ProfileField, ProfileMeta, ProjectBundle } from '../src/types'

const client = vi.hoisted(() => ({
  advanceStage: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(), confirmProfile: vi.fn(),
  verifyEvidence: vi.fn(), saveNote: vi.fn(), removePaper: vi.fn(), renameProject: vi.fn(), deleteProject: vi.fn(),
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

const step = (id: Journey['steps'][number]['id'], status: Journey['steps'][number]['status'], over: Partial<Journey['steps'][number]> = {}) =>
  ({ id, status, unlocked: status !== 'not_started', canComplete: false, blockedReason: null, ...over })

function bundle(over: Partial<ProjectBundle> = {}): ProjectBundle {
  return {
    project: { id: 'p1', title: 'Tutoring', originalIdea: 'idea', domain: '', currentStage: 'clarify', updatedAt: '2026-11-04T10:00:00Z', paperCount: 0, gapCount: 0, stages: [] },
    profile: [], profileMeta: null, journey: null, messages: [], papers: [], analyses: [], evidence: [], gaps: [], directions: [], history: [],
    searchScope: { sources: [], queries: [], ranAt: '', totalRetrieved: 0 },
    ...over,
  }
}
const set = (b: ProjectBundle) => { store.bundle = b }

beforeEach(() => {
  vi.clearAllMocks()
  Object.values(client).forEach((f) => typeof f === 'function' && 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockResolvedValue(undefined))
  store.refresh.mockResolvedValue(undefined)
})

describe('JourneyBar', () => {
  const journey = (steps: Journey['steps'], hint = 'Pick papers'): Journey => ({ current: 'literature', percent: 17, hint, steps })

  it('shows every step with its status in words for screen readers', () => {
    set(bundle({ journey: journey([step('clarify', 'completed'), step('literature', 'in_progress'), step('understand', 'not_started')]) }))
    render(<JourneyBar />)
    expect(screen.getByRole('navigation', { name: 'Research journey' })).toBeInTheDocument()
    expect(screen.getByText('Clarify').closest('li')).toHaveTextContent('completed')
    expect(screen.getByText('Papers').closest('li')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByLabelText('17 percent complete')).toBeInTheDocument()
  })

  it('explains why a step is not done instead of offering a continue button', () => {
    set(bundle({ journey: journey([step('literature', 'in_progress', { blockedReason: 'Select at least one paper' })]) }))
    render(<JourneyBar />)
    expect(screen.getByText('Select at least one paper')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('lets the user finish a step the server says is complete, then refreshes', async () => {
    set(bundle({ journey: journey([step('literature', 'in_progress', { canComplete: true })]) }))
    render(<JourneyBar />)
    await userEvent.click(screen.getByRole('button', { name: /Mark “Papers” done/ }))
    expect(client.advanceStage).toHaveBeenCalledWith('p1', 'literature')
    await waitFor(() => expect(store.refresh).toHaveBeenCalled())
  })

  it('shows the server refusal and does not refresh', async () => {
    client.advanceStage.mockRejectedValueOnce(new Error('Stage needs a selected paper'))
    set(bundle({ journey: journey([step('literature', 'in_progress', { canComplete: true })]) }))
    render(<JourneyBar />)
    await userEvent.click(screen.getByRole('button', { name: /done/ }))
    expect(await screen.findByText('Stage needs a selected paper')).toBeInTheDocument()
    expect(store.refresh).not.toHaveBeenCalled()
  })

  it('renders nothing without journey data', () => {
    set(bundle())
    const { container } = render(<JourneyBar />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('ProfilePanel', () => {
  const fields: ProfileField[] = [
    { key: 'domain', label: 'Field', hint: 'The research field.', value: 'Education', status: 'confirmed', source: 'user' },
    { key: 'target', label: 'Who', hint: 'The group you study.', value: '', status: 'missing', source: 'ai' },
    { key: 'constraints', label: 'Constraints', hint: 'Limits.', value: 'Public data; 3 months', status: 'tentative', source: 'ai' },
  ]
  const meta = (over: Partial<ProfileMeta> = {}): ProfileMeta => ({ version: 3, status: 'IN_PROGRESS', searchReady: false, canReview: true, canConfirm: false, blocking: [], lastReviewedVersion: null, ...over })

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
})

describe('ActivityPanel', () => {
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
    const cell = screen.getByText('Two-week follow-up').closest('td')!
    await userEvent.click(within(cell).getByText('Source quote'))
    expect(within(cell).getByText(/Follow-up lasted two weeks/)).toBeInTheDocument()
    expect(within(cell).getByText('Location: Abstract')).toBeInTheDocument()
    expect(within(cell).getByText('Not checked')).toBeInTheDocument()
    await userEvent.click(within(cell).getByRole('button', { name: 'It matches' }))
    expect(client.verifyEvidence).toHaveBeenCalledWith('p1', 'e1', 'verified')
    await waitFor(() => expect(store.refresh).toHaveBeenCalled())
  })

  it('can reject a quote that does not match the source', async () => {
    set(withMatrix())
    renderTab('matrix')
    const cell = screen.getByText('Two-week follow-up').closest('td')!
    await userEvent.click(within(cell).getByRole('button', { name: 'It does not match' }))
    expect(client.verifyEvidence).toHaveBeenCalledWith('p1', 'e1', 'rejected')
  })

  it('does not show a quote link for an empty cell', () => {
    set(withMatrix())
    renderTab('matrix')
    expect(screen.getAllByText('Source quote')).toHaveLength(1)
  })

  it('says when a quote has no location instead of inventing one', async () => {
    const b = withMatrix()
    b.evidence = [{ ...quote, location: undefined }]
    set(b)
    renderTab('matrix')
    expect(screen.getByText('No location was reported for this quote.')).toBeInTheDocument()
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
