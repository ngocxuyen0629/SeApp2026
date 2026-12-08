// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
const store = vi.hoisted(() => ({ bundle: null as unknown, thinking: false, refresh: vi.fn(), setDirection: vi.fn() }))
vi.mock('../src/store/project', () => ({ useProject: () => store }))
import { DirectionsPanel } from '../src/features/workspace/DirectionsPanel'
import { GapsPanel } from '../src/features/workspace/GapsPanel'

beforeEach(() => {
  vi.clearAllMocks()
  store.bundle = {
    evidence: [], papers: [], directions: [{ id: 'direction', gapId: 'gap', title: 'Replication', rank: 1,
      selection: 'proposed', researchQuestion: 'Does it generalise?', rationale: '', method: '', uncertainties: [],
      novelty: { value: null, rationale: 'Unknown novelty' }, feasibility: { value: 4, rationale: '' }, impact: { value: null, rationale: '' } }],
    gaps: [{ id: 'gap', title: 'Candidate gap', description: '', type: 'Methodological', status: 'needs_verification',
      reasoning: '', relatedPaperIds: [], links: [], checks: [], questions: [], knownLimitations: [], updatedAt: '2026-11-10',
      verification: { insufficientEvidence: true, novelty: null, feasibility: null, impact: null, papers: [
        { title: 'Published source', provider: 'openalex', url: 'https://example.org/source', externalId: 'W1',
          stance: 'CONTEXTUAL', quote: 'Exact abstract quote.', claim: 'Limited evidence', evidenceId: 'e1' },
        { title: 'PDF source', provider: 'openalex', url: 'https://example.org/pdf', externalId: 'W2',
          stance: 'CONTRADICTING', quote: 'Verbatim PDF quote.', claim: 'Verbatim PDF quote.', pdfPage: 6, evidenceId: 'e2' },
      ] } }],
  }
})

it('shows unknown direction scores without inventing a numeric value', () => {
  render(<DirectionsPanel />)
  expect(screen.getByRole('img', { name: 'Novelty: Not assessed' })).toBeVisible()
  expect(screen.getByRole('img', { name: 'Feasibility: 4 out of 5' })).toBeVisible()
  expect(screen.getByText(/Unknown novelty/)).toBeVisible()
})

it('renders M6 source titles, links, real quotes and the evidence limitation', () => {
  render(<GapsPanel wide={true} onAsk={vi.fn()} />)
  expect(screen.getByRole('link', { name: 'Published source' })).toHaveAttribute('href', 'https://example.org/source')
  expect(screen.getByText('Exact abstract quote.')).toBeVisible()
  expect(screen.getByText(/PDF p\. 6/)).toBeVisible()
  expect(screen.getByText('Verbatim PDF quote.')).toBeVisible()
  expect(screen.getByText(/Insufficient evidence/)).toBeVisible()
})

it('verifies the open gap and shows an actionable failure on that gap', async () => {
  const onAsk = vi.fn().mockRejectedValueOnce(new Error('Gateway unavailable'))
  render(<GapsPanel wide={true} onAsk={onAsk} />)
  await userEvent.click(screen.getByRole('button', { name: 'Validate this gap' }))
  expect(onAsk).toHaveBeenCalledWith('Verify “Candidate gap”', 'gap')
  expect(await screen.findByRole('alert')).toBeVisible()
})
