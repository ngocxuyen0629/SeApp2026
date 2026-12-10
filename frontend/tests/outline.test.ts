import { describe, expect, it } from 'vitest'
import { buildOutline, citeKey, readiness, toMarkdown } from '@/lib/outline'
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

describe('outline', () => {
  it('builds a cite key from the first author, year and title', () => {
    expect(citeKey(paper('a'))).toBe('rostova2024latency')
  })
  it('says what is missing instead of inventing text', () => {
    const o = buildOutline(bundle([]), 'paper')
    expect(o.sections[0].subs[1].filled).toBe(false)
    expect(o.sections[3].subs[0].filled).toBe(false)
    expect(readiness(bundle([])).score).toBe(0)
  })
  it('cites only selected papers when some are selected, in the chosen style', () => {
    const b = bundle([paper('a', 'selected'), { ...paper('b'), title: 'Other thing entirely' }])
    const md = toMarkdown(buildOutline(b, 'paper'), b, 'ieee', true)
    expect(md).toContain('[1] Anna Rostova')
    expect(md).not.toContain('Other thing')
    expect(toMarkdown(buildOutline(b, 'paper'), b, 'bibtex', false)).toContain('\cite{rostova2024latency}')
  })
})
