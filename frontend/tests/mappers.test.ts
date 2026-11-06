import { describe, expect, it } from 'vitest'
import {
  replyFromView, toChatMessage, toDirection, toGap, toHistory, toProfile,
  type ClarificationView, type DirectionDto, type GapDto,
} from '../src/api/mappers'
import type { Evidence } from '../src/types'

const evidence: Evidence[] = [
  { id: 'e1', paperId: 'p1', quote: 'Follow-up lasted two weeks.', kind: 'limitation', verification: 'unchecked' },
  { id: 'e2', paperId: 'p2', quote: 'Another quote.', kind: 'finding', verification: 'unchecked' },
]

const gap = (over: Partial<GapDto> = {}): GapDto => ({
  id: 'g1', title: 'No long-term retention', description: 'Follow-up is short.', gapType: 'EVALUATION',
  claimOrigin: 'EXPLICIT_LIMITATION', verificationStatus: 'PROPOSED', reasoningSummary: 'Stated by the authors',
  knownLimitations: ['one study'], verificationBrief: { verificationQuestions: [{ id: 'q1', question: 'Is there a 6-month study?' }] },
  evidenceLinks: [
    { evidenceId: 'e1', relation: 'SUPPORTING', explanation: 'stated' },
    { evidenceId: 'e2', relation: 'CONTRADICTING', explanation: null },
    { evidenceId: 'e1', relation: 'CONTEXTUAL', explanation: null },
  ],
  questions: [{ id: 'rq1', text: 'Does retention last 6 months?', rationale: null }], directions: [],
  reviewedAt: null, createdAt: '2026-11-04T10:00:00Z', ...over,
})

describe('toGap', () => {
  it('maps type, status and evidence links', () => {
    const g = toGap(gap(), evidence)
    expect(g.type).toBe('Evaluation / Outcome')
    expect(g.status).toBe('candidate')
    expect(g.links.map((l) => l.relation)).toEqual(['supporting', 'contradicting', 'contextual'])
    expect(g.links[0].explanation).toBe('stated')
    expect(g.links[1].explanation).toBe('')
  })

  it('separates what the authors said from what the AI inferred', () => {
    expect(toGap(gap(), evidence).links.every((l) => l.claimKind === 'explicit_limitation')).toBe(true)
    expect(toGap(gap({ claimOrigin: 'POTENTIAL_GAP' }), evidence).links.every((l) => l.claimKind === 'system_inference')).toBe(true)
    expect(toGap(gap({ claimOrigin: 'POTENTIAL_GAP', evidenceLinks: [] }), []).claimOrigin).toBe('system_inference')
  })

  it('preserves scope, assumptions and refutation criteria from the stored verification brief', () => {
    const brief = {
      claim: 'No long-term evidence in this scope', scope: { problem: 'Retention', population: 'First-year students' },
      assumptions: [{ id: 'a1', statement: 'Short-term gains might persist' }],
      refutationCriteria: [{ questionId: 'q1', observation: 'A long-term controlled study exists', effect: 'REFUTE', scopeMatch: 'Same population' }],
    }
    expect(toGap(gap({ verificationBrief: brief }), evidence).verificationBrief).toEqual(brief)
  })

  it('lists each related paper once', () => {
    expect(toGap(gap(), evidence).relatedPaperIds.sort()).toEqual(['p1', 'p2'])
  })

  it('never reports a check as passed: nothing has been checked yet', () => {
    const g = toGap(gap(), evidence)
    expect(g.checks).toHaveLength(1)
    expect(g.checks.every((c) => c.result === 'pending')).toBe(true)
    expect(g.counterSearches).toEqual([])
  })

  it.each([
    ['PROPOSED', 'candidate'], ['UNDER_VERIFICATION', 'needs_verification'], ['NEEDS_REVIEW', 'needs_verification'],
    ['EVIDENCE_SUPPORTED', 'evidence_supported'], ['UNSUPPORTED', 'refuted'], ['CONTRADICTED', 'refuted'], ['SOMETHING_NEW', 'candidate'],
  ])('status %s -> %s', (backend, ui) => {
    expect(toGap(gap({ verificationStatus: backend }), evidence).status).toBe(ui)
  })

  it.each([
    ['POPULATION', 'Population'], ['CONTEXT', 'Context'], ['METHODOLOGICAL', 'Methodological'], ['DATASET', 'Dataset'],
    ['REPRODUCIBILITY', 'Replication'], ['THEORETICAL', 'Theoretical'], ['APPLICATION', 'Application'], ['OTHER', 'Other'], ['???', 'Other'],
  ])('gap type %s -> %s', (backend, ui) => {
    expect(toGap(gap({ gapType: backend }), evidence).type).toBe(ui)
  })

  it('tolerates a missing brief, quotes and reasoning', () => {
    const g = toGap(gap({ verificationBrief: null, reasoningSummary: null, evidenceLinks: [], questions: [] }), [])
    expect(g.checks).toEqual([])
    expect(g.reasoning).toBe('')
    expect(g.links).toEqual([])
    expect(g.relatedPaperIds).toEqual([])
  })

  it('uses the review time as the last update when there is one', () => {
    expect(toGap(gap({ reviewedAt: '2026-11-05T00:00:00Z' }), evidence).updatedAt).toBe('2026-11-05T00:00:00Z')
  })
})

describe('toDirection', () => {
  const dto: DirectionDto = {
    id: 'd1', gapId: 'g1', researchQuestionId: 'rq1', title: 'Six-month cohort', problemStatement: 'Does retention last?',
    rationale: 'extend', proposedMethod: 'cohort', selectionStatus: 'PROPOSED', selectedAt: null, createdAt: '2026-11-04T10:00:00Z',
  }

  it('flags directions as unassessed because nothing scores them yet', () => {
    const d = toDirection(dto, 1)
    expect(d.assessed).toBe(false)
    expect(d.novelty.value).toBe(0)
  })

  it('maps selection states', () => {
    expect(toDirection({ ...dto, selectionStatus: 'SELECTED' }, 1).selection).toBe('selected')
    expect(toDirection({ ...dto, selectionStatus: 'REJECTED' }, 1).selection).toBe('dismissed')
    expect(toDirection({ ...dto, selectionStatus: 'ALTERNATIVE' }, 1).selection).toBe('proposed')
  })

  it('copes with empty optional fields', () => {
    const d = toDirection({ ...dto, gapId: null, problemStatement: null, rationale: null, proposedMethod: null }, 2)
    expect(d.gapId).toBe('')
    expect(d.method).toBe('')
    expect(d.rank).toBe(2)
  })
})

describe('clarification chat', () => {
  it('shows quick replies only on the newest agent message', () => {
    const m = { id: 'm', sequence: 2, role: 'ASSISTANT', text: 'Who?', reply: { question: 'Who?', options: ['A', 'B'] }, timestamp: 't' }
    expect(toChatMessage(m, true).options).toEqual(['A', 'B'])
    expect(toChatMessage(m, false).options).toBeUndefined()
  })

  it('never offers quick replies on a user message', () => {
    const m = { id: 'm', sequence: 1, role: 'USER', text: 'Hello', reply: { options: ['A'] }, timestamp: 't' }
    const c = toChatMessage(m, true)
    expect(c.role).toBe('user')
    expect(c.options).toBeUndefined()
    expect(c.text).toBe('Hello')
  })

  it('drops the offline rehearsal banner from the chat text', () => {
    const m = { id: 'm', sequence: 2, role: 'ASSISTANT', text: 'FAKE/OFFLINE\nFAKE/OFFLINE: rehearsal data\nWhat is the field?', timestamp: 't' }
    expect(toChatMessage(m, true).text).toBe('What is the field?')
  })

  it('builds the agent reply from a session view', () => {
    const view = { sessionId: 's', revision: 3, runStatus: 'WAITING_USER', displayText: 'Which students?',
      reply: { kind: 'QUESTION', question: 'Which students?', options: ['University', 'School'], explanation: 'Narrows the search' } } as ClarificationView
    const r = replyFromView(view, 'a1')
    expect(r).toMatchObject({ id: 'a1', role: 'agent', text: 'Which students?', options: ['University', 'School'], explain: 'Narrows the search' })
  })

  it('falls back to a neutral line when the agent only updated the profile', () => {
    const r = replyFromView({ sessionId: 's', revision: 1, runStatus: 'WAITING_USER', reply: null } as ClarificationView, 'a1')
    expect(r.text).toBe('I updated the problem profile.')
    expect(r.options).toBeUndefined()
  })
})

describe('toProfile', () => {
  const view = {
    sessionId: 's', revision: 1, runStatus: 'WAITING_USER',
    profile: { version: 2, clarificationStatus: 'IN_PROGRESS', profileData: { fields: {
      domain: { value: 'Education', status: 'CONFIRMED', origin: 'USER' },
      target: { value: null, status: 'MISSING', origin: 'AI' },
      constraints: { value: [{ value: 'Public data' }, { value: '3 months' }], status: 'TENTATIVE', origin: 'AI' },
    } } },
  } as unknown as ClarificationView

  it('keeps who supplied each value and how sure the system is', () => {
    const [domain, target, constraints] = toProfile(view)
    expect(domain).toMatchObject({ key: 'domain', label: 'Field', value: 'Education', status: 'confirmed', source: 'user' })
    expect(target).toMatchObject({ value: '', status: 'missing', source: 'ai' })
    expect(constraints.value).toBe('Public data; 3 months')
    expect(constraints.status).toBe('tentative')
  })

  it('is empty without a session', () => {
    expect(toProfile(null)).toEqual([])
    expect(toProfile({ sessionId: 's', revision: 0, runStatus: 'X' })).toEqual([])
  })
})

describe('toHistory (English lines from structured data, not the server\'s Vietnamese text)', () => {
  const ev = (over: Partial<import('../src/api/mappers').HistoryEventDto>) =>
    ({ id: 'h', timestamp: 't', actor: 'SYSTEM', stage: null, title: 'x', detail: null, ...over })

  it('describes a stage that started without showing the raw stage name or Vietnamese', () => {
    const e = toHistory(ev({ stage: 'IDEA_CLARIFICATION', title: 'Bắt đầu chặng IDEA_CLARIFICATION',
      detail: 'Chặng IDEA_CLARIFICATION đã được khởi tạo', metadata: { stage: 'IDEA_CLARIFICATION', status: 'IN_PROGRESS' } }))
    expect(e.title).toBe('Started: Clarify idea')
    expect(e.detail).toBeUndefined()
  })

  it('keeps a completion note the user wrote but drops the generated one', () => {
    const base = { stage: 'LITERATURE_DISCOVERY', actor: 'USER', title: 'Hoàn thành chặng LITERATURE_DISCOVERY', metadata: { stage: 'LITERATURE_DISCOVERY', status: 'COMPLETED' } }
    expect(toHistory(ev({ ...base, detail: 'Enough papers for now' }))).toMatchObject({ title: 'Finished: Find papers', detail: 'Enough papers for now' })
    expect(toHistory(ev({ ...base, detail: 'Hoàn thành chặng LITERATURE_DISCOVERY' })).detail).toBeUndefined()
  })

  it('describes paper, gap, direction and AI-run events', () => {
    expect(toHistory(ev({ title: 'Đã chọn bài báo nghiên cứu', detail: 'Tutoring study [SELECTED]', metadata: { projectPaperId: 'x', relevanceStatus: 'SELECTED' } })))
      .toMatchObject({ title: 'Paper included', detail: 'Tutoring study' })
    expect(toHistory(ev({ title: 'Paper', detail: 'Old [REJECTED]', metadata: { projectPaperId: 'x', relevanceStatus: 'REJECTED' } })).title).toBe('Paper excluded')
    expect(toHistory(ev({ title: 'Phát hiện Gap nghiên cứu: No long-term data', detail: 'Short follow-up', metadata: { gapId: 'g' } })))
      .toMatchObject({ title: 'Gap proposed: No long-term data', detail: 'Short follow-up' })
    expect(toHistory(ev({ title: 'Hướng nghiên cứu: Six-month cohort', metadata: { directionId: 'd', selectionStatus: 'SELECTED' } })))
      .toMatchObject({ title: 'Direction: Six-month cohort', detail: 'Status: selected' })
    expect(toHistory(ev({ actor: 'AI', title: 'Thực thi AI Agent: GAP_DISCOVERY', metadata: { agentRunId: 'r', workflowType: 'GAP_DISCOVERY', status: 'COMPLETED' } })))
      .toMatchObject({ title: 'AI run: Gap search', detail: 'Status: completed' })
  })

  it('falls back to the server text when it does not recognise the event', () => {
    expect(toHistory(ev({ title: 'Something else', detail: 'details' }))).toMatchObject({ title: 'Something else', detail: 'details' })
  })

  it('maps journey stages and actors', () => {
    const e = toHistory({ id: 'h', timestamp: 't', actor: 'AI', stage: 'GAP_DISCOVERY', title: 'Gaps generated', detail: null })
    expect(e).toMatchObject({ actor: 'ai', stage: 'gaps', detail: undefined })
    expect(toHistory({ id: 'h', timestamp: 't', actor: 'SYSTEM', stage: null, title: 'x', detail: 'd' })).toMatchObject({ actor: 'system', stage: 'idea', detail: 'd' })
  })
})

import { intentOf } from '../src/api/client'

describe('intentOf', () => {
  it.each([
    ['Find papers', 'papers'], ['Compare methods', 'compare'], ['Show research gaps', 'gaps'], ['Suggest directions', 'directions'],
  ])('quick reply "%s" -> %s', (text, intent) => expect(intentOf(text)).toBe(intent))

  it('does not mistake "research" for "search"', () => {
    expect(intentOf('show me the research gaps')).toBe('gaps')
    expect(intentOf('I want to research something')).toBe('help')
    expect(intentOf('please search for papers')).toBe('papers')
  })

  it('does not treat the word "idea" as a request for directions', () => {
    expect(intentOf('my idea is about students')).toBe('help')
  })

  it.each([
    ['tìm bài báo', 'papers'], ['so sánh phương pháp', 'compare'], ['khoảng trống nghiên cứu', 'gaps'], ['đề xuất hướng', 'directions'],
    ['analyse the papers', 'papers'], ['analyze them', 'compare'], ['what can you do?', 'help'],
  ])('"%s" -> %s', (text, intent) => expect(intentOf(text)).toBe(intent))
})
