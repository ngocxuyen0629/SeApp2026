// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
const store = vi.hoisted(() => ({ bundle: null as unknown, thinking: false, refresh: vi.fn(), setDirection: vi.fn() }))
vi.mock('../src/store/project', () => ({ useProject: () => store }))
import { DirectionsPanel } from '../src/features/workspace/DirectionsPanel'
import { GapsPanel } from '../src/features/workspace/GapsPanel'
import type { Direction, Gap } from '../src/types'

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
        { title: 'PDF source', provider: 'openalex', url: 'https://example.org/pdf', externalId: 'W2',
          stance: 'CONTRADICTING', quote: 'Verbatim PDF quote.', claim: 'Verbatim PDF quote.', pdfPage: 6, evidenceId: 'e2' },
      ] } }],
  }
})

it('dismisses a direction and offers restoration instead of selection', async () => {
  const bundle = store.bundle as { directions: Direction[] }
  const { rerender } = render(<DirectionsPanel />)
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(store.setDirection).toHaveBeenCalledWith('direction', 'dismissed')
  bundle.directions[0].selection = 'dismissed'
  rerender(<DirectionsPanel />)
  expect(screen.queryByRole('button', { name: 'Choose this' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
  expect(store.setDirection).toHaveBeenCalledWith('direction', 'proposed')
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

it('shows the cited validation evidence for a direction’s source gap', async () => {
  const bundle = store.bundle as { gaps: Gap[]; directions: Direction[] }
  bundle.gaps[0].verification!.citationAnchors = [
    { text: 'Most studies measured immediate performance.', evidenceIds: ['e1'] },
  ]
  Object.assign(bundle.directions[0], {
    rationale: 'A previous study measured immediate performance.',
    method: 'Propose a six-month follow-up.',
    citationAnchors: [{ text: 'A previous study measured immediate performance.', evidenceIds: ['e1'] }],
  })
  render(<DirectionsPanel compact />)
  await userEvent.click(screen.getByRole('button', { name: 'View details: Replication' }))
  const section = screen.getByRole('region', { name: 'Details: Replication' })
  await userEvent.click(within(section).getByText('Research details and limitations'))
  expect(within(within(section).getByText(/A previous study measured/)).getByRole('button', { name: '[S1]' })).toBeVisible()
  expect(within(within(section).getByText('Propose a six-month follow-up.')).queryByRole('button')).not.toBeInTheDocument()
  const sources = within(section).getByText('Evidence for the source gap')
  expect(sources.closest('details')).not.toHaveAttribute('open')
  await userEvent.click(sources)
  const finding = within(sources.closest('details')!).getByText(/Most studies measured immediate performance/)
  await userEvent.click(within(finding).getByRole('button', { name: '[S1]' }))
  expect(within(screen.getByRole('region', { name: 'Evidence [S1]' })).getByText('Exact abstract quote.')).toBeVisible()
})

it('uses the source gap status on fallback drafts and only shows available scores', async () => {
  const bundle = store.bundle as { directions: { unverifiedDraft?: boolean }[] }
  bundle.directions[0].unverifiedDraft = true
  render(<DirectionsPanel compact />)
  expect(screen.getByText('Needs verification')).toBeVisible()
  expect(screen.queryByText('Unverified draft')).not.toBeInTheDocument()
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: /novelty|feasibility|impact/i })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'View details: Replication' }))
  await userEvent.click(screen.getByText('AI assessment (for reference)'))
  expect(screen.getByText('novelty: Not assessed')).toBeVisible()
  expect(screen.getByText('feasibility: 4/5')).toBeVisible()
})

it('shows a concise M6 summary and keeps the full report available on demand', async () => {
  render(<GapsPanel wide={true} onAsk={vi.fn()} />)
  expect(screen.getByText('Delayed retention is rarely measured.')).toBeVisible()
  expect(screen.getByText(/Insufficient evidence/)).not.toBeVisible()
  expect(screen.getByText('novelty: 4/5')).not.toBeVisible()
  expect(screen.queryByText('Exact abstract quote.')).not.toBeInTheDocument()
  expect(screen.getByText('Comparison is uncommon.')).not.toBeVisible()
  expect(screen.getByText('First-year students')).not.toBeVisible()
  const sources = screen.getByText('Validation sources')
  expect(sources.closest('summary')).toHaveTextContent('Validation sources · Inconclusive · 2 sources')
  await userEvent.click(sources)
  expect(screen.getByText(/Insufficient evidence/)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: '[S1]' }))
  const published = screen.getByRole('region', { name: 'Evidence [S1]' })
  expect(within(published).getByRole('link', { name: 'Open source' })).toHaveAttribute('href', 'https://example.org/source')
  expect(screen.getByText('Exact abstract quote.')).toBeVisible()
  expect(screen.getByText('Challenges')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: '[S2]' }))
  expect(screen.getByText('Location: PDF p. 6')).toBeVisible()
  expect(screen.getByText('Verbatim PDF quote.')).toBeVisible()
  await userEvent.click(screen.getByText('Research details and limitations'))
  await userEvent.click(screen.getByText('AI assessment (for reference)'))
  expect(screen.getByText('novelty: 4/5')).toBeVisible()
  expect(screen.getByText('Comparison is uncommon.')).toBeVisible()
  expect(screen.getByText('First-year students')).toBeVisible()
  expect(screen.getByText('Abstracts only.')).toBeVisible()
})

it('keeps Validate available without showing empty validation results', async () => {
  const bundle = store.bundle as { gaps: { verification?: object }[] }
  delete bundle.gaps[0].verification
  const onAsk = vi.fn().mockRejectedValueOnce(new Error('Gateway unavailable'))
  render(<GapsPanel wide={true} onAsk={onAsk} />)
  expect(screen.queryByText('No saved source check')).not.toBeInTheDocument()
  expect(screen.queryByText('Validation sources')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Validate this gap' }))
  expect(onAsk).toHaveBeenCalledWith('Verify “Candidate gap”', 'gap')
  expect(await screen.findByRole('alert')).toBeVisible()
})

it('opens cited excerpts inline in reasoning and limitations', async () => {
  const bundle = store.bundle as { gaps: { verification: { citationAnchors?: object[] } }[] }
  bundle.gaps[0].verification.citationAnchors = [
    { text: 'Most studies measured immediate performance.', evidenceIds: ['e1', 'unknown'] },
    { text: 'Abstracts only.', evidenceIds: ['e2'] },
  ]
  render(<GapsPanel wide onAsk={vi.fn()} />)
  const reasoning = screen.getByText('Why the AI thinks so')
  await userEvent.click(reasoning)
  await userEvent.click(within(reasoning.closest('details')!).getByRole('button', { name: '[S1]' }))
  expect(within(screen.getByRole('region', { name: 'Evidence [S1]' })).getByText('Exact abstract quote.')).toBeVisible()
  const limitations = screen.getByText('Research details and limitations')
  await userEvent.click(limitations)
  await userEvent.click(within(limitations.closest('details')!).getByRole('button', { name: '[S2]' }))
  expect(within(screen.getByRole('region', { name: 'Evidence [S2]' })).getByText('Location: PDF p. 6')).toBeVisible()
})

it('opens saved discovery citations without labeling them as validation sources', async () => {
  const bundle = store.bundle as { gaps: Gap[]; evidence: object[] }
  const gap = bundle.gaps[0]
  delete gap.verification
  bundle.evidence = [{
    id: 'e1', paperId: 'paper', quote: 'The intervention lasted two weeks.', location: 'Methods',
    external: { title: 'Classroom study', url: 'https://example.org/study' },
  }]
  gap.links = [{ evidenceId: 'e1', relation: 'supporting', explanation: 'Study length', claimKind: 'system_inference' }]
  gap.knownLimitations = ['The study lasted two weeks.', 'Long-term outcomes are unknown.']
  gap.checks = [{ id: 'q1', label: 'What happens after a semester?', result: 'pending', detail: '' }]
  gap.verificationBrief = {
    ...gap.verificationBrief,
    claim: 'The intervention lasted two weeks.',
    citationAnchors: [
      { text: 'The intervention lasted two weeks.', evidenceIds: ['e1'] },
      { text: gap.knownLimitations[0], evidenceIds: ['e1'] },
    ],
  }
  render(<GapsPanel wide onAsk={vi.fn()} />)
  expect(screen.queryByText('Validation sources')).not.toBeInTheDocument()
  expect(within(screen.getByText(/The intervention lasted two weeks/)).getByRole('button', { name: '[E1]' })).toBeVisible()
  const details = screen.getByText('Research details and limitations')
  await userEvent.click(details)
  const report = within(details.closest('details')!)
  expect(report.getByText('What happens after a semester?')).not.toBeVisible()
  await userEvent.click(report.getByText('Gap discovery checklist'))
  expect(report.getByText('What happens after a semester?')).toBeVisible()
  expect(report.getAllByRole('button', { name: '[E1]' })).toHaveLength(1)
  await userEvent.click(report.getByRole('button', { name: '[E1]' }))
  const citation = within(screen.getByRole('region', { name: 'Evidence [E1]' }))
  expect(citation.getByText('The intervention lasted two weeks.')).toBeVisible()
  expect(citation.getByText('Location: Methods')).toBeVisible()
})

it('opens the cited HTML section and the companion arXiv PDF separately', async () => {
  const bundle = store.bundle as { gaps: { verification: { papers: object[] } }[] }
  bundle.gaps[0].verification.papers.push({
    title: 'ar5iv source', provider: 'openalex', externalId: 'W3', stance: 'CONTRADICTING',
    quote: 'Exact quote from the HTML.', location: 'HTML · 4.1 Experimental Settings',
    url: 'https://arxiv.org/pdf/2105.15203', sectionUrl: 'https://ar5iv.labs.arxiv.org/html/2105.15203#S4.SS1',
  })
  render(<GapsPanel wide onAsk={vi.fn()} />)
  await userEvent.click(screen.getByText('Validation sources'))
  await userEvent.click(screen.getByRole('button', { name: '[S3]' }))
  expect(screen.getByText('Exact quote from the HTML.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Open HTML excerpt' }))
    .toHaveAttribute('href', 'https://ar5iv.labs.arxiv.org/html/2105.15203#S4.SS1')
  expect(screen.getByRole('link', { name: 'Open arXiv PDF' }))
    .toHaveAttribute('href', 'https://arxiv.org/pdf/2105.15203')
})
