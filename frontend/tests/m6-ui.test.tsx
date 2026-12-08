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
    gaps: [{ id: 'gap', title: 'Candidate gap', description: 'Few studies measure delayed retention.', type: 'Methodological', status: 'needs_verification',
      reasoning: 'Most studies measured immediate performance.', relatedPaperIds: [], links: [], checks: [], questions: [], knownLimitations: ['Abstracts only.'], updatedAt: '2026-11-10',
      verificationBrief: { claim: 'Delayed retention is rarely measured.', scope: { population: 'First-year students' } },
      verification: { insufficientEvidence: true, novelty: { value: 4, rationale: 'Comparison is uncommon.' }, feasibility: null, impact: null, papers: [
        { title: 'Published source', provider: 'openalex', url: 'https://example.org/source', externalId: 'W1',
          stance: 'CONTEXTUAL', quote: 'Exact abstract quote.', claim: 'Limited evidence', evidenceId: 'e1' },
      ] } }],
  }
})

it('shows direction estimates only when requested, without inventing unknown scores', async () => {
  render(<DirectionsPanel />)
  expect(screen.getByText('feasibility: 4/5')).not.toBeVisible()
  await userEvent.click(screen.getByText('AI assessment (for reference)'))
  expect(screen.getByText('novelty: Not assessed')).toBeVisible()
  expect(screen.getByText('feasibility: 4/5')).toBeVisible()
  expect(screen.getByText(/Unknown novelty/)).toBeVisible()
  expect(screen.getByText(/without a validated scoring rubric/)).toBeVisible()
})

it('labels fallback directions as unverified drafts and shows only available scores', async () => {
  const bundle = store.bundle as { directions: { unverifiedDraft?: boolean }[] }
  bundle.directions[0].unverifiedDraft = true
  render(<DirectionsPanel compact />)
  expect(screen.getByText('Unverified draft — no papers found')).toBeVisible()
  expect(screen.queryByRole('columnheader', { name: /novelty|feasibility|impact/i })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'View details: Replication' }))
  await userEvent.click(screen.getByText('AI assessment (for reference)'))
  expect(screen.getByText('novelty: Not assessed')).toBeVisible()
  expect(screen.getByText('feasibility: 4/5')).toBeVisible()
})

it('shows a concise M6 summary and keeps the full report available on demand', async () => {
  render(<GapsPanel wide={true} onAsk={vi.fn()} />)
  expect(screen.getByText('Delayed retention is rarely measured.')).toBeVisible()
  expect(screen.getByText(/Insufficient evidence/)).toBeVisible()
  expect(screen.getByText('novelty: 4/5')).not.toBeVisible()
  expect(screen.queryByText('Exact abstract quote.')).not.toBeInTheDocument()
  expect(screen.getByText('Comparison is uncommon.')).not.toBeVisible()
  expect(screen.getByText('First-year students')).not.toBeVisible()
  await userEvent.click(screen.getByText('Sources checked · 1'))
  await userEvent.click(screen.getByRole('button', { name: 'Published source' }))
  expect(screen.getByRole('link', { name: 'Open source' })).toHaveAttribute('href', 'https://example.org/source')
  expect(screen.getByText('Exact abstract quote.')).toBeVisible()
  await userEvent.click(screen.getByText('AI assessment (for reference)'))
  expect(screen.getByText('novelty: 4/5')).toBeVisible()
  expect(screen.getByText('Comparison is uncommon.')).toBeVisible()
  await userEvent.click(screen.getByText('Research details and limitations'))
  expect(screen.getByText('First-year students')).toBeVisible()
  expect(screen.getByText('Abstracts only.')).toBeVisible()
})

it('verifies the open gap and shows an actionable failure on that gap', async () => {
  const onAsk = vi.fn().mockRejectedValueOnce(new Error('Gateway unavailable'))
  render(<GapsPanel wide={true} onAsk={onAsk} />)
  await userEvent.click(screen.getByRole('button', { name: 'Validate this gap' }))
  expect(onAsk).toHaveBeenCalledWith('Verify “Candidate gap”', 'gap')
  expect(await screen.findByRole('alert')).toBeVisible()
})
