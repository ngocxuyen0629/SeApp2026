import { describe, expect, it } from 'vitest'
import { evidenceStats, filterEvidence, toBibTeX } from '@/lib/evidence'
import type { Evidence, Paper, ProjectBundle } from '@/types'

const paper: Paper = {
  id: 'a', title: 'Latency in retrieval', authors: ['Anna Rostova', 'Li Wei'], year: 2024, venue: 'JBI', doi: '10.1/x', url: '', citations: 1,
  relevance: 50, abstract: '', level: 'full_text', selection: 'selected', readStatus: 'read', tags: [],
}
const ev = (id: string, over: Partial<Evidence> = {}): Evidence =>
  ({ id, paperId: 'a', quote: 'Hybrid retrieval cut errors', kind: 'finding', verification: 'unchecked', location: 'p. 9', ...over })
const bundle = (evidence: Evidence[]) => ({ papers: [paper], evidence, gaps: [], history: [] } as unknown as ProjectBundle)
const all = { query: '', kind: 'all', verification: 'all' } as const

describe('evidence helpers', () => {
  const b = bundle([ev('1', { verification: 'verified' }), ev('2', { kind: 'limitation', quote: 'Small sample', location: undefined }), ev('3', { verification: 'rejected' })])

  it('counts verified, rejected and located quotes', () => {
    expect(evidenceStats(b)).toMatchObject({ total: 3, verified: 1, rejected: 1, located: 2, verifiedPct: 33, locatedPct: 67 })
    expect(evidenceStats(bundle([])).verifiedPct).toBe(0)
  })
  it('filters by text (quote or paper), kind and check status', () => {
    expect(filterEvidence(b, { ...all, query: 'sample' }).map((e) => e.id)).toEqual(['2'])
    expect(filterEvidence(b, { ...all, query: 'rostova' })).toHaveLength(3)
    expect(filterEvidence(b, { ...all, kind: 'limitation' }).map((e) => e.id)).toEqual(['2'])
    expect(filterEvidence(b, { ...all, verification: 'verified' }).map((e) => e.id)).toEqual(['1'])
  })
  it('writes BibTeX with the authors joined by "and"', () => {
    const bib = toBibTeX([paper])
    expect(bib).toContain('@article{rostova2024latency,')
    expect(bib).toContain('author = {Anna Rostova and Li Wei}')
    expect(bib).toContain('doi = {10.1/x}')
  })
})
