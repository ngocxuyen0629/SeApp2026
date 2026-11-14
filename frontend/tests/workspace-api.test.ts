import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/api/http', () => ({ apiRequest: vi.fn(), ApiError: class extends Error {} }))
vi.mock('../src/api/demo', () => ({ demoEnabled: () => false, demo: {} }))
import { apiRequest } from '../src/api/http'
import { getProject } from '../src/api/client'

beforeEach(() => { vi.mocked(apiRequest).mockReset() })

it('keeps M4/M5 load failures distinct from legitimately empty data', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (path.endsWith('/matrix') || path.endsWith('/gaps')) throw new Error('Server unavailable')
    if (path === '/projects/project') return { id: 'project', title: 'Test', domain: null, originalIdea: 'Idea', currentStage: 'GAP_DISCOVERY', stages: [], updatedAt: '2026-11-05' }
    if (path.endsWith('/papers') || path.endsWith('/directions')) return []
    return null
  })
  const bundle = await getProject('project')
  expect(bundle?.loadErrors).toEqual({ matrix: true, gaps: true })
  expect(bundle?.gaps).toEqual([])
})

it('searches with the profile query and falls back to the plain idea when that finds nothing', async () => {
  const { askAgent } = await import('../src/api/client')
  const sent: string[] = []
  vi.mocked(apiRequest).mockImplementation(async (_m, path, body) => {
    if (path.endsWith('/literature-searches')) { sent.push((body as { query: string }).query); return { results: sent.length === 1 ? [] : [{ paper: { id: 'n1' } }] } }
    return undefined
  })
  const bundle = {
    project: { id: 'p', originalIdea: 'plain idea', stages: [{ id: 'clarify', status: 'completed' }] },
    papers: [], analyses: [], gaps: [], directions: [], messages: [], clarification: { searchQuery: '("a" OR "b") AND "c"' },
  } as never
  const reply = await askAgent(bundle, 'Find papers')
  expect(sent).toEqual(['("a" OR "b") AND "c"', 'plain idea'])
  expect(reply.message.text).toContain('1 new paper')
})
