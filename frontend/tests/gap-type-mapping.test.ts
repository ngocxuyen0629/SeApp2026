import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/api/http', () => ({ apiRequest: vi.fn(), ApiError: class extends Error {
  constructor(message: string, readonly status: number) { super(message) }
} }))
vi.mock('../src/api/demo', () => ({ demoEnabled: () => false, demo: {} }))
import { apiRequest } from '../src/api/http'
import { listGaps, verifyGap } from '../src/api/client'

const CASES = [['THEORETICAL', 'Theoretical'], ['APPLICATION', 'Application'], ['OTHER', 'Other']] as const

const report = (gapId: string, gapType?: string) => ({
  gapId, gapTitle: 'Gap', gapDescription: 'Description', ...(gapType ? { gapType } : {}), status: 'EVIDENCE_SUPPORTED',
  reasoningSummary: 'Supported', knownLimitations: [], insufficientEvidence: false,
  novelty: null, feasibility: null, impact: null, papers: [], directions: [],
})

beforeEach(() => { vi.mocked(apiRequest).mockReset() })

it('maps theoretical, application and other gap types in the gap list', async () => {
  vi.mocked(apiRequest).mockResolvedValue(CASES.map(([raw], i) => ({
    id: `g${i}`, title: 'Gap', description: 'Description', gapType: raw, verificationStatus: 'PROPOSED', createdAt: '2026-11-19',
  })))
  const gaps = await listGaps('p')
  expect(gaps.map((g) => g.type)).toEqual(CASES.map(([, label]) => label))
})

it.each(CASES)('keeps gap type %s after verification', async (raw, label) => {
  vi.mocked(apiRequest).mockResolvedValue(report('g', raw))
  const { gap } = await verifyGap('p', 'g')
  expect(gap.type).toBe(label)
  expect(gap.status).toBe('evidence_supported')
})

it('falls back to Other when the report or list omits or does not recognise the gap type', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report('g'))
  expect((await verifyGap('p', 'g')).gap.type).toBe('Other')
  vi.mocked(apiRequest).mockResolvedValue([{ id: 'g', title: 'Gap', description: 'D', gapType: 'NEW_KIND', verificationStatus: 'PROPOSED', createdAt: '2026-11-19' }])
  expect((await listGaps('p'))[0].type).toBe('Other')
})
