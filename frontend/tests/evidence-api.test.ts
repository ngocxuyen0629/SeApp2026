import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/api/http', () => ({ apiRequest: vi.fn(), ApiError: class extends Error {} }))
vi.mock('../src/api/demo', () => ({ demoEnabled: () => false, demo: {} }))
import { apiRequest } from '../src/api/http'
import { addPaperManually, addSearchResults, listSearches, loadMissingEvidence } from '../src/api/client'

beforeEach(() => { vi.mocked(apiRequest).mockReset() })

it('fetches no evidence list when the server count matches what is already loaded', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ totalCount: 2 })
  expect(await loadMissingEvidence('p', ['a', 'b'])).toEqual([])
  expect(apiRequest).toHaveBeenCalledTimes(1)
})

it('adds quotes from outside papers (a gap check) with their source, and reads a paper quote location', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_m, path) => {
    if (path.endsWith('/evidence/stats')) return { totalCount: 4 }
    return {
      last: true,
      content: [
        { id: 'a', paperId: 'p1', evidenceText: 'known', sourceLocation: null, evidenceType: 'RESEARCH_FINDING', verificationStatus: 'VERIFIED' },
        { id: 'x', paperId: 'p1', evidenceText: 'on the server only', sourceLocation: { field: 'findings', location: 'Table 2' }, evidenceType: 'RESEARCH_FINDING', verificationStatus: 'UNVERIFIED' },
        { id: 'm6', paperId: null, evidenceText: 'claim text', verificationStatus: 'NEEDS_REVIEW', evidenceType: 'CONTRADICTING_EVIDENCE',
          sourceLocation: { provider: 'OPENALEX', title: 'Quantized models', year: 2024, venue: 'EMNLP', doi: '10.1/q', url: 'https://x.org/q', abstractOnly: false, quote: 'the verbatim quote' } },
        { id: 'm6b', paperId: null, evidenceText: 'only a claim', verificationStatus: 'UNVERIFIED', evidenceType: 'SUPPORTING_EVIDENCE', sourceLocation: { provider: 'ARXIV', title: 'T', abstractOnly: true } },
      ],
    }
  })
  const extra = await loadMissingEvidence('p-new', ['a'])
  expect(extra.map((e) => e.id)).toEqual(['x', 'm6', 'm6b'])
  expect(extra[0]).toMatchObject({ paperId: 'p1', location: 'Table 2', kind: 'finding' })
  expect(extra[1]).toMatchObject({ kind: 'counter', verification: 'needs_review', quote: 'the verbatim quote', location: 'OPENALEX · quote from the source',
    external: { title: 'Quantized models', year: 2024, venue: 'EMNLP', doi: '10.1/q', abstractOnly: false } })
  expect(extra[2]).toMatchObject({ kind: 'supporting', quote: '', claim: 'only a claim' })
})

it('does not refetch the list while the server count and the loaded quotes are unchanged', async () => {
  const calls: string[] = []
  vi.mocked(apiRequest).mockImplementation(async (_m, path) => {
    calls.push(path)
    if (path.endsWith('/evidence/stats')) return { totalCount: 2 }
    return { last: true, content: [{ id: 'm6', paperId: null, evidenceText: 'c', evidenceType: 'OTHER', verificationStatus: 'UNVERIFIED', sourceLocation: { provider: 'X', title: 'T' } }] }
  })
  await loadMissingEvidence('p-cache', ['a'])
  await loadMissingEvidence('p-cache', ['a'])
  expect(calls.filter((c) => c.includes('/evidence?')).length).toBe(1)
})

it('sends a hand-typed paper with the fields the server expects', async () => {
  vi.mocked(apiRequest).mockResolvedValue(undefined)
  await addPaperManually('p', { title: ' My paper ', doi: '10.1/x', year: 2023, authors: ['A'], abstract: '' })
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/p/papers', expect.objectContaining({
    title: 'My paper', doi: '10.1/x', publicationYear: 2023, abstractText: null, authors: ['A'], sourceProvider: 'MANUAL',
  }))
})

it('lists earlier searches newest first and brings in only the papers that are new', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_m, path) => {
    if (path === '/projects/p/literature-searches') return [
      { id: 's1', provider: 'OPENALEX', query: 'old', status: 'COMPLETED', resultCount: 1, errorMessage: null, createdAt: '2026-01-01T00:00:00Z' },
      { id: 's2', provider: 'OPENALEX', query: 'new', status: 'COMPLETED', resultCount: 2, errorMessage: null, createdAt: '2026-02-01T00:00:00Z' },
    ]
    if (path === '/literature-searches/s2') return { results: [{ paper: { id: 'k' } }, { paper: { id: 'n' } }] }
    return undefined
  })
  expect((await listSearches('p')).map((s) => s.id)).toEqual(['s2', 's1'])
  expect(await addSearchResults('p', 's2', ['k'])).toBe(1)
  expect(apiRequest).toHaveBeenCalledWith('POST', '/projects/p/papers/n')
  expect(apiRequest).not.toHaveBeenCalledWith('POST', '/projects/p/papers/k')
})


it('keeps external AI observations separate from verbatim source quotes', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ totalCount: 1 }).mockResolvedValueOnce({
    content: [{
      id: 'context', paperId: null, evidenceText: 'The source did not test transfer.', evidenceType: 'CONTEXT',
      verificationStatus: 'UNVERIFIED',
      sourceLocation: { title: 'Adjacent study', provider: 'OPENALEX', doi: '10.1000/test', claim: 'The source did not test transfer.' },
    }],
  })
  const [evidence] = await loadMissingEvidence('p-context', [])
  expect(evidence).toMatchObject({ quote: '', claim: 'The source did not test transfer.',
    external: { title: 'Adjacent study', url: 'https://doi.org/10.1000/test' } })
})
