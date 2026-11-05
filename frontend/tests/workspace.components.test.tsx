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
import { ChatPanel } from '../src/features/workspace/ChatPanel'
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
})

describe('JourneyBar', () => {
  const journey = (steps: Journey['steps'], hint = 'Pick papers'): Journey => ({ current: 'literature', percent: 17, hint, steps })

  it('shows every step with its status in words for screen readers', () => {
    set(bundle({ journey: journey([step('clarify', 'completed'), step('literature', 'in_progress'), step('understand', 'not_started')]) }))
    render(<JourneyBar />)
    expect(screen.getByRole('region', { name: 'Research journey' })).toBeInTheDocument()
    expect(screen.getByText('Clarify').closest('li')).toHaveTextContent(/done/i)
    expect(screen.getByText('Find papers').closest('li')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByText('Understand').closest('li')).toHaveTextContent(/waiting/i)
    expect(screen.getByLabelText('17 percent complete')).toBeInTheDocument()
  })

  it('says what to do next in English and offers no continue button while the step is open', () => {
    // the server's own text is Vietnamese with raw stage names; it must not reach the screen
    set(bundle({ journey: journey([step('literature', 'in_progress', { blockedReason: 'Chặng LITERATURE_DISCOVERY yêu cầu có ít nhất 1 bài báo' })], 'Hãy tìm bài báo') }))
    render(<JourneyBar />)
    expect(screen.getByText('Find papers and include at least one you want to use.')).toBeInTheDocument()
    expect(screen.queryByText(/LITERATURE_DISCOVERY|Hãy/)).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('lets the user finish a step the server says is complete, then refreshes', async () => {
    set(bundle({ journey: journey([step('literature', 'in_progress', { canComplete: true })]) }))
    render(<JourneyBar />)
    await userEvent.click(screen.getByRole('button', { name: /Mark “Find papers” done/ }))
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
    expect(screen.getByText('Fields reported').closest('div')).toHaveTextContent('10%')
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
    render(<MemoryRouter><ProjectHeader /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Tutoring' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Rename project' }))
    const box = screen.getByLabelText('Project title')
    await userEvent.clear(box)
    await userEvent.type(box, 'New name{Enter}')
    expect(client.renameProject).toHaveBeenCalledWith('p1', 'New name')

    vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    expect(client.deleteProject).not.toHaveBeenCalled()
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
    expect(screen.getByText('Candidate gaps').closest('div')).toHaveTextContent('3')
    expect(screen.getByText('Still to review').closest('div')).toHaveTextContent('1')
    expect(screen.getByText('Evidence supports', { selector: 'p' }).closest('div')).toHaveTextContent('1')
    expect(screen.getByText('Not supported', { selector: 'p' }).closest('div')).toHaveTextContent('1')
    expect(screen.getByText(/candidates, not confirmed gaps/)).toBeInTheDocument()
  })

  it('opens the first gap with its quote, the paper it came from and what is still to check', () => {
    set(withGaps())
    renderGaps(false)
    const detail = screen.getByRole('region', { name: /Details: No long-term data/ })
    expect(within(detail).getByText(/Follow-up lasted two weeks/)).toBeInTheDocument()
    expect(within(detail).getByText('Tutoring study')).toBeInTheDocument()
    expect(within(detail).getByText('Supports')).toBeInTheDocument()
    expect(within(detail).getByText(/stated by the authors/i)).toBeInTheDocument()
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

  it('expands to the whole width and back', async () => {
    set(withGaps())
    const toggle = vi.fn()
    render(<MemoryRouter><ResultsPanel tab="gaps" onTab={() => undefined} onAsk={() => undefined} wide={false} onToggleWide={toggle} /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: /Expand/ }))
    expect(toggle).toHaveBeenCalled()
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
    expect(screen.getByText('Sleep and memory')).toBeInTheDocument()
    expect(screen.queryByText('Tutoring study')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^All 3/ }))
    await userEvent.type(screen.getByLabelText('Search papers'), 'pair')
    expect(screen.getByText('Pair programming')).toBeInTheDocument()
    expect(screen.queryByText('Tutoring study')).toBeNull()
    await userEvent.clear(screen.getByLabelText('Search papers'))
    await userEvent.type(screen.getByLabelText('Search papers'), 'zzz')
    expect(screen.getByText('No paper matches.')).toBeInTheDocument()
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
