import { describe, expect, it } from 'vitest'
import { citeKey, readiness } from '@/lib/outline'
import type { Paper, ProjectBundle } from '@/types'

const paper = (id: string, selection: Paper['selection'] = 'candidate'): Paper => ({
  id, title: 'Latency bottlenecks in retrieval', authors: ['Anna Rostova'], year: 2024, venue: 'JBI', doi: null, url: '', citations: 3,
  abstract: '', level: 'abstract_only', selection, readStatus: 'unread', tags: [],
})
const bundle = (papers: Paper[]): ProjectBundle => ({
  project: { id: 'p', title: 'EHR RAG', originalIdea: 'Faster summaries', domain: 'Health', currentStage: 'gaps', updatedAt: '', paperCount: papers.length, gapCount: 0, stages: [] },
  profile: [], profileMeta: null, clarification: null, journey: null, messages: [], papers, analyses: [], evidence: [], gaps: [], directions: [], history: [],
  searchScope: { sources: [], queries: [], ranAt: '', totalRetrieved: 0 },
})

describe('citations and readiness', () => {
  it('builds a cite key from the first author, year and title', () => {
    expect(citeKey(paper('a'))).toBe('rostova2024latency')
  })
  it('scores an empty project as not ready', () => {
    expect(readiness(bundle([])).score).toBe(0)
  })
})
