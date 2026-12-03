import { beforeEach, expect, it, vi } from 'vitest'
import type { ProjectBundle } from '../src/types'

vi.mock('../src/api/http', () => ({ apiRequest: vi.fn(), ApiError: class extends Error {} }))
vi.mock('../src/api/demo', () => ({ demoEnabled: () => false }))

import { apiRequest } from '../src/api/http'
import { askAgent, getProject } from '../src/api/client'

const request = vi.mocked(apiRequest)
const project = { id: 'project', title: 'Retention', originalIdea: 'Long-term outcomes', stages: [], updatedAt: '2026-11-05' }
const brief = {
  claim: 'Long-term retention has not been measured',
  scope: { population: 'Rural students' },
  verificationQuestions: [{ id: 'q1', question: 'Is there a six-month follow-up?' }],
}
const gap = {
  id: 'retention', title: 'Retention gap', description: 'Follow-up was short',
  gapType: 'POPULATION', claimOrigin: 'EXPLICIT_LIMITATION', verificationStatus: 'PROPOSED',
  verificationBrief: brief, reasoningSummary: 'Initial assessment', knownLimitations: [],
  evidenceLinks: [{ evidenceId: 'original', relation: 'SUPPORTING', explanation: 'Author limitation' }],
  questions: [{ text: 'Does retention last?' }], createdAt: '2026-11-05',
}
const report = {
  gapId: gap.id, gapTitle: gap.title, gapDescription: gap.description,
  status: 'EVIDENCE_SUPPORTED', reasoningSummary: 'Checked follow-up studies',
  knownLimitations: [], insufficientEvidence: false, papers: [], directions: [],
}

beforeEach(() => { request.mockReset() })

it('keeps the full gap, original evidence and the latest server verdict after verification', async () => {
  let verified = false
  request.mockImplementation(async (method, path) => {
    if (path === '/projects/project') return { ...project, stages: [{ stage: 'IDEA_CLARIFICATION', status: 'COMPLETED' }] }
    if (path.endsWith('/papers') || path.endsWith('/directions')) return []
    if (path.endsWith('/gaps')) return [verified ? {
      ...gap,
      verificationStatus: 'UNSUPPORTED', // The server can have a newer manual review.
      reasoningSummary: report.reasoningSummary,
      evidenceLinks: [...gap.evidenceLinks, { evidenceId: 'counter', relation: 'CONTRADICTING', explanation: 'New follow-up study' }],
    } : gap]
    if (method === 'POST' && path.endsWith('/retention/verification')) {
      verified = true
      return report
    }
    if (path.endsWith('/chat/report')) return { id: 'saved', text: 'Báo cáo đã lưu.', section: 'gaps', createdAt: '2026-11-15' }
    return null
  })

  const initial = (await getProject(project.id))!
  expect(await askAgent(initial, 'Verify gap retention', gap.id)).toMatchObject({ tab: 'gaps', reload: true })
  const after = (await getProject(project.id))!.gaps[0]
  expect(after).toMatchObject({
    type: 'Population', claimOrigin: 'explicit_limitation', verificationBrief: brief,
    checks: [{ id: 'q1', label: 'Is there a six-month follow-up?' }],
    status: 'refuted', reasoning: 'Checked follow-up studies', questions: ['Does retention last?'],
    links: [{ evidenceId: 'original', relation: 'supporting' }, { evidenceId: 'counter', relation: 'contradicting' }],
  })
})

it('verifies the selected gap instead of the first one, even during clarification', async () => {
  request.mockResolvedValueOnce([{ id: 'other' }, gap]).mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ id: 'saved', text: 'Báo cáo đã lưu.', section: 'gaps', createdAt: '2026-11-15' })
  const bundle = { project } as ProjectBundle
  const result = await askAgent(bundle, 'Verify gap retention', gap.id)
  expect(request).toHaveBeenCalledWith('POST', '/projects/project/gaps/retention/verification')
  expect(result.reload).toBe(true)
})

it('does not run verification on another gap if the selected one was deleted', async () => {
  request.mockResolvedValueOnce([{ id: 'other' }])
  const bundle = { project } as ProjectBundle
  const result = await askAgent(bundle, 'Verify gap retention', gap.id)
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith('GET', '/projects/project/gaps')
  expect(result.message.text).toContain('no longer available')
})

it('runs the same verification workflow from a natural-language tool plan', async () => {
  const bundle = {
    project: { ...project, stages: [{ id: 'clarify', status: 'completed' }] },
  } as ProjectBundle
  request.mockResolvedValueOnce({ action: 'verify_gap', gap_id: gap.id })
    .mockResolvedValueOnce([{ id: 'other' }, gap]).mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ id: 'saved', text: 'Báo cáo đã lưu.', section: 'gaps', createdAt: '2026-11-15' })

  const result = await askAgent(bundle, 'Kiểm chứng gap retention')
  expect(request).toHaveBeenNthCalledWith(1, 'POST', '/projects/project/chat/plan', { text: 'Kiểm chứng gap retention' })
  expect(request).toHaveBeenNthCalledWith(3, 'POST', '/projects/project/gaps/retention/verification')
  expect(result.message).toMatchObject({ id: 'saved', resultTab: 'gaps' })
})

it('does not verify a gap when the planner returns an informational reply', async () => {
  const bundle = {
    project: { ...project, stages: [{ id: 'clarify', status: 'completed' }] },
  } as ProjectBundle
  const text = 'Đừng kiểm chứng gap, chỉ xem thôi'
  request.mockResolvedValueOnce({ action: 'respond', message: 'Bạn có thể xem gap trong tab Gaps.' })
  expect((await askAgent(bundle, text)).message.text).toContain('xem gap')
  expect(request).toHaveBeenCalledExactlyOnceWith('POST', '/projects/project/chat/plan', { text })
})

it('reads direction scores and the latest selection from the server after verification and reload', async () => {
  const scored = {
    id: 'scored', gapId: gap.id, title: 'Longer follow-up', selectionStatus: 'SELECTED',
    details: {
      researchQuestion: 'Does retention last six months?', resources: ['Follow-up data'],
      contribution: 'Long-term estimate', uncertainties: ['Dropout'],
      novelty: 4, noveltyRationale: 'New population', feasibility: 3, feasibilityRationale: 'Recruitment',
      impact: 5, impactRationale: 'Long-term outcomes',
    },
  }
  const unscored = {
    id: 'unscored', gapId: gap.id, title: 'Legacy proposal', selectionStatus: 'PROPOSED',
    details: { novelty: null, feasibility: null, impact: null },
  }
  request.mockImplementation(async (method, path) => {
    if (path === '/projects/project') return { ...project, stages: [{ stage: 'IDEA_CLARIFICATION', status: 'COMPLETED' }] }
    if (path.endsWith('/gaps')) return [gap]
    if (path.endsWith('/directions')) return [scored, unscored]
    if (method === 'POST' && path.endsWith('/verification')) {
      return { ...report, directions: [{ id: scored.id, ...scored.details, selection: 'PROPOSED' }] }
    }
    if (path.endsWith('/papers')) return []
    return null
  })

  const initial = (await getProject(project.id))!
  await askAgent(initial, 'Verify gap retention', gap.id)
  const reloaded = (await getProject(project.id))!
  expect(reloaded.directions[0]).toMatchObject({
    assessed: true, selection: 'selected', researchQuestion: scored.details.researchQuestion,
    resources: ['Follow-up data'], contribution: 'Long-term estimate', uncertainties: ['Dropout'],
    novelty: { value: 4, rationale: 'New population' }, feasibility: { value: 3, rationale: 'Recruitment' },
    impact: { value: 5, rationale: 'Long-term outcomes' },
  })
  expect(reloaded.directions[1]).toMatchObject({ assessed: false, selection: 'proposed' })
  expect((await askAgent(reloaded, 'directions')).message.text).not.toContain('not scored')
})
