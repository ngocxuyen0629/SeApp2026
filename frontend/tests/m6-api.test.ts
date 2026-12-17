import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/api/http', () => ({ apiRequest: vi.fn(), apiEventStream: vi.fn(), ApiError: class extends Error {
  constructor(message: string, readonly status: number) { super(message) }
} }))
vi.mock('../src/api/demo', () => ({ demoEnabled: () => false, demo: {} }))
import { apiRequest, apiEventStream, ApiError } from '../src/api/http'
import { getProject, verifyGap } from '../src/api/client'

const report = (gapId = 'gap') => ({
  gapId, gapTitle: 'Candidate', gapDescription: 'An unverified question', status: 'NEEDS_REVIEW',
  reasoningSummary: 'Evidence is incomplete', knownLimitations: ['Abstracts only'], insufficientEvidence: true,
  novelty: { value: null, rationale: 'Unknown novelty' }, feasibility: { value: 4, rationale: 'Available data' }, impact: null,
  papers: [{ provider: 'openalex', externalId: 'W1', title: 'A real source', year: 2025, venue: 'Journal',
    doi: '10.1234/test', url: 'https://example.org/paper', stance: 'CONTEXTUAL', claim: 'Limited scope',
    quote: 'Exact abstract sentence.', confidence: .7, evidenceId: 'evidence' }],
  directions: [{ id: `${gapId}-direction`, title: 'Candidate direction', researchQuestion: 'Does it generalise?',
    rationale: 'Unknown generalisation', method: 'Independent replication', resources: ['Open data'],
    contribution: 'Validation', uncertainties: ['Sample bias'], novelty: null, noveltyRationale: 'Unknown novelty',
    feasibility: 4, feasibilityRationale: 'Available data', impact: null, impactRationale: 'Unknown impact', selection: 'SELECTED' }],
})

function mockProject(reportError?: number, reviewed = false) {
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (path.endsWith('/verification')) {
      if (reportError) throw new ApiError('Report unavailable', reportError)
      return report()
    }
    if (path.endsWith('/gaps')) return [{ id: 'gap', title: 'Candidate', description: 'An unverified question', gapType: 'METHODOLOGICAL',
      verificationStatus: reviewed ? 'EVIDENCE_SUPPORTED' : 'NEEDS_REVIEW', claimOrigin: 'POTENTIAL_GAP', evidenceLinks: [], questions: [], directions: [], knownLimitations: [], createdAt: '2026-11-10' }]
    if (path.endsWith('/directions')) return [{ id: 'gap-direction', gapId: 'gap', title: 'Candidate direction', selectionStatus: 'SELECTED' },
      { id: 'm5-direction', gapId: 'gap', title: 'Original M5 proposal', selectionStatus: 'PROPOSED' }]
    if (path.endsWith('/papers')) return []
    if (path === '/projects/reload') return { id: 'reload', title: 'UI test', originalIdea: 'Idea', currentStage: 'GAP_VERIFICATION', stages: [], updatedAt: '2026-11-10' }
    return null
  })
}

beforeEach(() => { vi.mocked(apiRequest).mockReset() })

it('preserves unknown M6 scores and their rationale after verify', async () => {
  vi.mocked(apiEventStream).mockImplementationOnce(async (_path, _body, receive) => {
    receive({ type: 'result', data: report() })
  })
  const update = vi.fn()
  const result = await verifyGap('post', 'gap', update)
  expect(update).toHaveBeenCalledWith({ type: 'status', scope: 'workflow', text: 'Finding sources and checking evidence for the gap…' })
  expect(apiEventStream).toHaveBeenCalledWith('/projects/post/gaps/gap/verification/stream', {}, expect.any(Function), 330000, true)
  expect(apiRequest).not.toHaveBeenCalled()
  expect(result.directions[0].novelty).toEqual({ value: null, rationale: 'Unknown novelty' })
  expect(result.directions[0].impact.value).toBeNull()
  expect(result.directions[0].feasibility.value).toBe(4)
})

it('loads the saved M6 report on a fresh workspace load with source quotes and current selection', async () => {
  mockProject()
  const bundle = await getProject('reload')
  expect(apiRequest).toHaveBeenCalledWith('GET', '/projects/reload/gaps/gap/verification')
  expect(bundle?.gaps[0].reasoning).toBe('Evidence is incomplete')
  expect(bundle?.gaps[0].type).toBe('Methodological')
  expect(bundle?.gaps[0].verification?.papers[0].quote).toBe('Exact abstract sentence.')
  expect(bundle?.directions[0].novelty.value).toBeNull()
  expect(bundle?.directions[0].selection).toBe('selected')
  expect(bundle?.directions[0].method).toBe('Independent replication')
})

it('distinguishes an unavailable saved report from a gap that has never been verified', async () => {
  mockProject(502)
  expect((await getProject('reload'))?.loadErrors?.verification).toBe(true)
  mockProject(404)
  expect((await getProject('reload'))?.loadErrors?.verification).toBeUndefined()
})

it('preserves a later human verdict while retaining the saved AI verdict separately', async () => {
  mockProject(undefined, true)
  const bundle = await getProject('reload')
  expect(bundle?.gaps[0].status).toBe('evidence_supported')
  expect(bundle?.gaps[0].verification?.status).toBe('NEEDS_REVIEW')
})

it('keeps M5 directions on a verified gap and deduplicates current M6 directions by ID', async () => {
  mockProject()
  const directions = (await getProject('reload'))!.directions
  expect(directions.map((d) => d.id)).toEqual(['gap-direction', 'm5-direction'])
  expect(directions[1].assessed).toBe(false)
})


it('does not relabel a preserved gap discovery direction as a verification proposal', async () => {
  const saved = report()
  vi.mocked(apiRequest).mockResolvedValue({
    ...saved,
    directions: [...saved.directions, { ...saved.directions[0], id: 'draft', verificationProposal: false }],
  })
  const result = await verifyGap('p', 'gap')
  expect(result.directions[0].source).toBe('verification')
  expect(result.directions[1].source).toBeUndefined()
})
