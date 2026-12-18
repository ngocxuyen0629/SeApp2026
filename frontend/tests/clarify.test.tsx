// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ProfileField, ProfileMeta, ProjectBundle } from '../src/types'

const client = vi.hoisted(() => ({
  advanceStage: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(), confirmProfile: vi.fn(),
  describeError: (e: unknown) => (e instanceof Error ? e.message : 'failed'),
}))
vi.mock('../src/api/client', () => client)

const store = vi.hoisted(() => ({ bundle: null as unknown, thinking: false, refresh: vi.fn(), retryClarification: vi.fn(), cancelClarification: vi.fn() }))
vi.mock('../src/store/project', () => ({ useProject: () => ({ status: 'ready', bundle: store.bundle, thinking: store.thinking, ...store }) }))

import { toClarification } from '../src/api/mappers'
import { ChatPanel } from '../src/features/workspace/ChatPanel'
import { ProfilePanel } from '../src/features/workspace/ProfilePanel'

const user = (id: string, text: string): ChatMessage => ({ id, role: 'user', text })
const agent = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: 'agent', text, ...extra })

function bundle(over: Partial<ProjectBundle> = {}, clarifyDone = false): ProjectBundle {
  return {
    project: { id: 'p1', title: 'Tutoring', originalIdea: 'Does AI tutoring help?', domain: '', currentStage: 'clarify', updatedAt: '2026-11-04T10:00:00Z', paperCount: 0, gapCount: 0,
      stages: [{ id: 'clarify', status: clarifyDone ? 'completed' : 'in_progress' }] },
    profile: [], profileMeta: null, clarification: null, journey: null, messages: [], papers: [], analyses: [], evidence: [], gaps: [], directions: [], history: [],
    searchScope: { sources: [], queries: [], ranAt: '', totalRetrieved: 0 },
    ...over,
  }
}
const set = (b: ProjectBundle, thinking = false) => { store.bundle = b; store.thinking = thinking }

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); Element.prototype.scrollIntoView = () => undefined })

describe('toClarification', () => {
  it('reads the open question and the search terms from a session', () => {
    const view = {
      sessionId: 's', revision: 1, runStatus: 'WAITING_USER', initialSearchQuery: '"AI tutoring" AND retention',
      pendingQuestion: { field: 'research_problem', reason: 'MISSING' },
      profile: { version: 1, clarificationStatus: 'IN_PROGRESS', profileData: { search_keywords: { core_terms: ['AI tutoring', { term: 'retention' }], synonyms: [{ value: 'learning gains' }], optional_terms: [] } } },
    }
    expect(toClarification(view)).toEqual({
      revision: 1,
      pending: { field: 'research_problem', reason: 'MISSING' }, searchQuery: '"AI tutoring" AND retention',
      keywords: { core: ['AI tutoring', 'retention'], synonyms: ['learning gains'], optional: [] },
      pendingTurn: null,
    })
  })

  it('is null without a session and has no pending question when none is open', () => {
    expect(toClarification(null)).toBeNull()
    expect(toClarification({ sessionId: 's', revision: 0, runStatus: 'X' })?.pending).toBeNull()
  })
})

describe('Clarification in the shared chat', () => {
  const convo = [
    user('u0', 'Does AI tutoring help?'),
    agent('a1', 'Which group of students do you want to focus on? This changes which papers matter.'),
    user('u1', 'University undergraduates'),
    agent('a2', 'What would count as working better?', { options: ['Exam scores', 'Retention', 'I don’t know yet'], explain: 'I will not assume a measure for you.' }),
  ]

  it('shows every message chronologically without clarification cards, steps or field labels', () => {
    set(bundle({ messages: convo, clarification: { pending: { field: 'outcome_measure', reason: 'MISSING' }, searchQuery: null, keywords: { core: [], synonyms: [], optional: [] } } }))
    const { container } = render(<ChatPanel onSend={vi.fn()} />)
    const turns = [...container.querySelectorAll('.agent-turn')]
    expect(turns.slice(0, -1).map((turn) => turn.querySelector('.agent-markdown')?.textContent ?? turn.textContent))
      .toEqual(convo.slice(0, -1).map((m) => m.text))
    expect(turns.at(-1)).toHaveTextContent('What would count as working better?')
    expect(screen.getByText('University undergraduates')).toBeVisible()
    expect(screen.getByText('I will not assume a measure for you.')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Starting idea' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Clarifying steps' })).toBeNull()
    expect(screen.queryByText('Missing · Measure')).toBeNull()
    expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'Send', exact: true })])
    expect(screen.getByLabelText('Message')).toHaveAttribute('rows', '1')
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
  })

  it('shows structured choices as text without quick-reply buttons', () => {
    set(bundle({ messages: convo }))
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByText('I don’t know yet', { selector: 'li' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'I don’t know yet' })).not.toBeInTheDocument()
  })

  it('sends a typed answer, clears the box and forgets the saved draft', async () => {
    set(bundle({ messages: convo }))
    const onSend = vi.fn()
    render(<ChatPanel onSend={onSend} />)
    const box = screen.getByLabelText('Message')
    await userEvent.type(box, 'Final exam scores')
    expect(localStorage.getItem('seapp.draft.p1')).toBe('Final exam scores')
    await userEvent.click(screen.getByRole('button', { name: 'Send', exact: true }))
    expect(onSend).toHaveBeenCalledWith('Final exam scores')
    expect(box).toHaveValue('')
    expect(localStorage.getItem('seapp.draft.p1')).toBeNull()
  })

  it('brings back a saved draft, and does not send while the AI is busy or the box is empty', async () => {
    localStorage.setItem('seapp.draft.p1', 'half an answer')
    set(bundle({ messages: convo }), true)
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByLabelText('Message')).toHaveValue('half an answer')
    expect(screen.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
    expect(screen.getByRole('status', { name: 'The AI is thinking' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Exam scores' })).toBeNull()
  })

  it('blocks new answers and lets the user retry or cancel a pending turn', async () => {
    set(bundle({ messages: convo, clarification: {
      pending: null, searchQuery: null, keywords: { core: [], synonyms: [], optional: [] },
      pendingTurn: { clientTurnId: 'turn-1', phase: 'ANALYZE' },
    } }))
    const onSend = vi.fn()
    render(<ChatPanel onSend={onSend} />)

    expect(screen.getByLabelText('Message')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
    expect(screen.getByText('Exam scores', { selector: 'li' })).toBeVisible()
    expect(onSend).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(store.retryClarification).toHaveBeenCalledWith('turn-1')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel turn' }))
    expect(store.cancelClarification).toHaveBeenCalled()
  })

  it('disables sending for an empty answer', () => {
    set(bundle({ messages: convo }))
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  })

  it('offers to start with the idea when nothing has been asked yet', async () => {
    set(bundle({ messages: [] }))
    const onSend = vi.fn()
    render(<ChatPanel onSend={onSend} />)
    await userEvent.click(screen.getByRole('button', { name: 'Start with my idea' }))
    expect(onSend).toHaveBeenCalledWith('Does AI tutoring help?')
  })

  it('points to the profile beside the chat when every question is answered', () => {
    set(bundle({ messages: [user('u0', 'idea'), agent('a1', 'Q1'), user('u1', 'A1')] }))
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByText('Check the missing details in your profile.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Open (Clarify|Understand)$/ })).toBeNull()
  })

  it('keeps expired structured options readable without adding historical reply buttons', () => {
    set(bundle({ messages: [
      agent('a1', 'Which outcome?', { options: ['Correctness'] }),
      user('u1', 'Correctness'),
      agent('a2', 'Which group?'),
    ] }))
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByRole('listitem')).toHaveTextContent('Correctness')
    expect(screen.queryByRole('button', { name: 'Correctness' })).toBeNull()
  })

  it('restores an automatically saved draft after remount without sharing it with another project', async () => {
    set(bundle({ messages: convo }))
    const first = render(<ChatPanel onSend={vi.fn()} />)
    await userEvent.type(screen.getByLabelText('Message'), 'Unsaved answer')
    first.unmount()
    const second = render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByLabelText('Message')).toHaveValue('Unsaved answer')
    second.unmount()
    set(bundle({ project: { ...bundle().project, id: 'p2' }, messages: convo }))
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('shows recovery failures without unlocking the pending turn', async () => {
    store.retryClarification.mockRejectedValueOnce(new Error('Retry failed'))
    set(bundle({ messages: convo, clarification: {
      pending: null, searchQuery: null, keywords: { core: [], synonyms: [], optional: [] },
      pendingTurn: { clientTurnId: 'turn-1', phase: 'ANALYZE' },
    } }))
    render(<ChatPanel onSend={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Retry failed')
    expect(screen.getByLabelText('Message')).toBeDisabled()
  })

  it('prompts for confirmation when ready and keeps the conversation readable once the profile is confirmed', async () => {
    const ready = bundle({ messages: convo, profileMeta: { version: 1, status: 'IN_PROGRESS', searchReady: true, canReview: true, canConfirm: true, blocking: [], lastReviewedVersion: 1 } })
    set(ready)
    const { rerender } = render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByText('Review and confirm your profile.')).toBeVisible()
    set({ ...ready, project: { ...ready.project, stages: [{ id: 'clarify', status: 'completed' }] } })
    rerender(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByLabelText('Message')).toBeEnabled()
    expect(screen.queryByText('Conversation closed')).toBeNull()
    set({ ...ready, profileMeta: { ...ready.profileMeta!, status: 'CLARIFIED' }, project: { ...ready.project, stages: [{ id: 'clarify', status: 'completed' }] } })
    rerender(<ChatPanel onSend={vi.fn()} />)
    expect(screen.queryByText('Review and confirm your profile.')).toBeNull()
    expect(screen.getByText(convo[1].text)).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).toBeNull()
    expect(screen.getByText('Conversation closed')).toBeInTheDocument()
  })

  it('leaves workflow requests and saved reports out of the clarifying chat', () => {
    set(bundle({ messages: [
      ...convo,
      { ...user('w1', 'Find papers'), clarification: false },
      agent('r1', 'Report table', { clarification: false }),
      user('w2', 'Compare methods'),
    ] }, true), true)
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByText(convo[1].text)).toBeInTheDocument()
    expect(screen.queryByText('Find papers')).toBeNull()
    expect(screen.queryByText('Report table')).toBeNull()
    expect(screen.queryByText('Compare methods')).toBeNull()
    expect(screen.queryByRole('status', { name: 'The AI is thinking' })).toBeNull()
  })
})

describe('ChatPanel keeps the same view across stages', () => {
  it('shows the shared chat while the idea is being clarified', () => {
    set(bundle({ messages: [agent('a1', 'Who are the students?')] }))
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.queryByRole('region', { name: 'AI clarification agent' })).toBeNull()
    expect(screen.getByLabelText('Message')).toBeInTheDocument()
  })

  it('keeps the conversation without a message box once the profile is confirmed', () => {
    set(bundle({ messages: [agent('a1', 'Anything else?')] }, true))
    render(<ChatPanel onSend={vi.fn()} />)
    expect(screen.getByText('Anything else?')).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).toBeNull()
  })
})

describe('ProfilePanel (numbered details, search terms)', () => {
  const fields: ProfileField[] = [
    { key: 'topic', label: 'Topic', hint: 'The subject.', value: 'AI tutoring', status: 'confirmed', source: 'user' },
    { key: 'domain', label: 'Field', hint: 'The research field.', value: '', status: 'missing', source: 'ai' },
  ]
  const meta = (over: Partial<ProfileMeta> = {}): ProfileMeta => ({ version: 2, status: 'IN_PROGRESS', searchReady: false, canReview: true, canConfirm: false, blocking: [], lastReviewedVersion: null, ...over })

  it('numbers the details and shows the version', () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel />)
    expect(screen.getByText('v2')).toBeInTheDocument()
    const items = within(screen.getByRole('list', { name: 'Profile details' })).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('1')
    expect(items[0]).toHaveTextContent('Topic')
    expect(items[1]).toHaveTextContent('2')
  })

  it('lists all planned queries in order alongside the search terms', () => {
    set(bundle({ profile: fields, profileMeta: meta(), clarification: { pending: null, searchQuery: '"AI tutoring" AND retention', searchQueries: ['"AI tutoring" AND retention', 'educational tutors and retention'], keywords: { core: ['AI tutoring'], synonyms: ['learning support'], optional: [] } } }))
    render(<ProfilePanel />)
    const terms = screen.getByRole('region', { name: 'Search terms' })
    expect(within(terms).getByText('AI tutoring')).toBeInTheDocument()
    expect(within(terms).getByText('learning support')).toBeInTheDocument()
    expect(within(terms).queryByText('Optional')).toBeNull()
    expect(within(terms).getByText('"AI tutoring" AND retention')).toBeInTheDocument()
    expect(within(terms).getByText('educational tutors and retention')).toBeInTheDocument()
  })

  it('has no search-terms section while there are none', () => {
    set(bundle({ profile: fields, profileMeta: meta(), clarification: { pending: null, searchQuery: null, keywords: { core: [], synonyms: [], optional: [] } } }))
    render(<ProfilePanel />)
    expect(screen.queryByRole('region', { name: 'Search terms' })).toBeNull()
  })

  it('offers the next step once the profile is confirmed', async () => {
    set(bundle({ profile: fields, profileMeta: meta({ status: 'CLARIFIED' }) }, true))
    const onAsk = vi.fn()
    render(<ProfilePanel onAsk={onAsk} />)
    await userEvent.click(screen.getByRole('button', { name: 'Find papers' }))
    expect(onAsk).toHaveBeenCalledWith('Find papers')
  })

  it('does not offer it before confirming', () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel onAsk={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Find papers' })).toBeNull()
  })
})
