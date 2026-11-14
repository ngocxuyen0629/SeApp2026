// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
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
import { ClarifyAgent, splitConversation } from '../src/features/workspace/ClarifyAgent'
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

describe('splitConversation', () => {
  it('separates the starting idea, answered questions and the open one', () => {
    const r = splitConversation([user('u0', 'idea'), agent('a1', 'Q1'), user('u1', 'A1'), agent('a2', 'Q2'), user('u2', 'A2'), agent('a3', 'Q3')])
    expect(r.seed?.text).toBe('idea')
    expect(r.answered.map((x) => [x.question.text, x.answer.text])).toEqual([['Q1', 'A1'], ['Q2', 'A2']])
    expect(r.open?.text).toBe('Q3')
  })

  it('has no open question when the last one was answered', () => {
    const r = splitConversation([user('u0', 'idea'), agent('a1', 'Q1'), user('u1', 'A1')])
    expect(r.open).toBeNull()
    expect(r.answered).toHaveLength(1)
  })

  it('copes with an empty conversation and one that does not start with the user', () => {
    expect(splitConversation([])).toEqual({ seed: null, answered: [], open: null })
    expect(splitConversation([agent('a1', 'Hello')]).open?.text).toBe('Hello')
  })
})

describe('toClarification', () => {
  it('reads the open question and the search terms from a session', () => {
    const view = {
      sessionId: 's', revision: 1, runStatus: 'WAITING_USER', initialSearchQuery: '"AI tutoring" AND retention',
      pendingQuestion: { field: 'research_problem', reason: 'MISSING' },
      profile: { version: 1, clarificationStatus: 'IN_PROGRESS', profileData: { search_keywords: { core_terms: ['AI tutoring', { term: 'retention' }], synonyms: [{ value: 'learning gains' }], optional_terms: [] } } },
    }
    expect(toClarification(view)).toEqual({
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

describe('ClarifyAgent', () => {
  const convo = [
    user('u0', 'Does AI tutoring help?'),
    agent('a1', 'Which group of students do you want to focus on? This changes which papers matter.'),
    user('u1', 'University undergraduates'),
    agent('a2', 'What would count as working better?', { options: ['Exam scores', 'Retention', 'I don’t know yet'], explain: 'I will not assume a measure for you.' }),
  ]

  it('shows the starting idea, the answered question collapsed and the open one with its reason and quick replies', async () => {
    set(bundle({ messages: convo, clarification: { pending: { field: 'outcome_measure', reason: 'MISSING' }, searchQuery: null, keywords: { core: [], synonyms: [], optional: [] } } }))
    render(<ClarifyAgent onSend={vi.fn()} />)
    expect(within(screen.getByRole('region', { name: 'Starting idea' })).getByText('Does AI tutoring help?')).toBeInTheDocument()

    const answered = screen.getByText(/Question 1/).closest('details')!
    expect(answered).not.toHaveAttribute('open')
    expect(within(answered).getByText('University undergraduates')).toBeInTheDocument()

    const open = screen.getByRole('article', { name: 'Open question' })
    expect(within(open).getByText('Question 2')).toBeInTheDocument()
    expect(within(open).getByText('What would count as working better?')).toBeInTheDocument()
    expect(within(open).getByText('Missing · Measure')).toBeInTheDocument()
    expect(within(open).getByText('I will not assume a measure for you.')).toBeInTheDocument()
    expect(within(open).getAllByRole('button').map((b) => b.textContent)).toEqual(['Exam scores', 'Retention', 'I don’t know yet'])
  })

  it('sends a quick reply as the answer', async () => {
    set(bundle({ messages: convo }))
    const onSend = vi.fn()
    render(<ClarifyAgent onSend={onSend} />)
    await userEvent.click(screen.getByRole('button', { name: 'I don’t know yet' }))
    expect(onSend).toHaveBeenCalledWith('I don’t know yet')
  })

  it('sends a typed answer, clears the box and forgets the saved draft', async () => {
    set(bundle({ messages: convo }))
    const onSend = vi.fn()
    render(<ClarifyAgent onSend={onSend} />)
    const box = screen.getByLabelText('Your answer')
    await userEvent.type(box, 'Final exam scores')
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(localStorage.getItem('seapp.draft.p1')).toBe('Final exam scores')
    await userEvent.click(screen.getByRole('button', { name: /Send answer/ }))
    expect(onSend).toHaveBeenCalledWith('Final exam scores')
    expect(box).toHaveValue('')
    expect(localStorage.getItem('seapp.draft.p1')).toBeNull()
  })

  it('brings back a saved draft, and does not send while the AI is busy or the box is empty', async () => {
    localStorage.setItem('seapp.draft.p1', 'half an answer')
    set(bundle({ messages: convo }), true)
    render(<ClarifyAgent onSend={vi.fn()} />)
    expect(screen.getByLabelText('Your answer')).toHaveValue('half an answer')
    expect(screen.getByRole('button', { name: /Send answer/ })).toBeDisabled()
    expect(screen.getByRole('status', { name: 'The AI is thinking' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Open question' })).toBeNull()
  })

  it('blocks new answers and lets the user retry or cancel a pending turn', async () => {
    set(bundle({ messages: convo, clarification: {
      pending: null, searchQuery: null, keywords: { core: [], synonyms: [], optional: [] },
      pendingTurn: { clientTurnId: 'turn-1', phase: 'ANALYZE' },
    } }))
    render(<ClarifyAgent onSend={vi.fn()} />)

    expect(screen.getByLabelText('Your answer')).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(store.retryClarification).toHaveBeenCalledWith('turn-1')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel turn' }))
    expect(store.cancelClarification).toHaveBeenCalled()
  })

  it('disables sending and saving for an empty answer', () => {
    set(bundle({ messages: convo }))
    render(<ClarifyAgent onSend={vi.fn()} />)
    expect(screen.getByRole('button', { name: /Send answer/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled()
  })

  it('offers to start with the idea when nothing has been asked yet', async () => {
    set(bundle({ messages: [] }))
    const onSend = vi.fn()
    render(<ClarifyAgent onSend={onSend} />)
    await userEvent.click(screen.getByRole('button', { name: 'Start with my idea' }))
    expect(onSend).toHaveBeenCalledWith('Does AI tutoring help?')
  })

  it('says what to do when every question is answered', () => {
    set(bundle({ messages: [user('u0', 'idea'), agent('a1', 'Q1'), user('u1', 'A1')] }))
    render(<ClarifyAgent onSend={vi.fn()} />)
    expect(screen.getByText(/No question is open/)).toBeInTheDocument()
  })

  it('shows where the user is among the three steps', () => {
    set(bundle({ messages: convo }))
    render(<ClarifyAgent onSend={vi.fn()} />)
    const steps = screen.getAllByRole('listitem').filter((li) => li.closest('ol')?.getAttribute('aria-label') === 'Clarifying steps')
    expect(steps).toHaveLength(3)
    expect(steps[1]).toHaveAttribute('aria-current', 'step')
    expect(steps[1]).toHaveTextContent('1 answered')
  })
})

describe('ChatPanel picks the right view', () => {
  it('shows the question-and-answer view while the idea is being clarified', () => {
    set(bundle({ messages: [agent('a1', 'Who are the students?')] }))
    render(<MemoryRouter><ChatPanel onSend={vi.fn()} /></MemoryRouter>)
    expect(screen.getByRole('region', { name: 'AI clarification agent' })).toBeInTheDocument()
  })

  it('goes back to the open conversation once the profile is confirmed', () => {
    set(bundle({ messages: [agent('a1', 'Anything else?')] }, true))
    render(<MemoryRouter><ChatPanel onSend={vi.fn()} /></MemoryRouter>)
    expect(screen.queryByRole('region', { name: 'AI clarification agent' })).toBeNull()
    expect(screen.getByLabelText('Message')).toBeInTheDocument()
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

  it('lists the search terms and the first search once there are some', () => {
    set(bundle({ profile: fields, profileMeta: meta(), clarification: { pending: null, searchQuery: '"AI tutoring" AND retention', keywords: { core: ['AI tutoring'], synonyms: ['learning support'], optional: [] } } }))
    render(<ProfilePanel />)
    const terms = screen.getByRole('region', { name: 'Search terms' })
    expect(within(terms).getByText('AI tutoring')).toBeInTheDocument()
    expect(within(terms).getByText('learning support')).toBeInTheDocument()
    expect(within(terms).queryByText('Optional')).toBeNull()
    expect(within(terms).getByText('"AI tutoring" AND retention')).toBeInTheDocument()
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
    await userEvent.click(screen.getByRole('button', { name: /Find papers with this profile/ }))
    expect(onAsk).toHaveBeenCalledWith('Find papers')
  })

  it('does not offer it before confirming', () => {
    set(bundle({ profile: fields, profileMeta: meta() }))
    render(<ProfilePanel onAsk={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /Find papers with this profile/ })).toBeNull()
  })
})
