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

it('searches for papers with the clarified profile’s query, falling back to the original idea', async () => {
  const { searchQueryOf } = await import('../src/api/client')
  const base = { project: { originalIdea: 'Tôi muốn nghiên cứu về giáo dục' } } as Parameters<typeof searchQueryOf>[0]
  expect(searchQueryOf(base)).toBe('Tôi muốn nghiên cứu về giáo dục')
  expect(searchQueryOf({ ...base, clarification: { pending: null, stuckTurn: null, searchQuery: ' classroom participation ', keywords: { core: [], synonyms: [], optional: [] } } }))
    .toBe('classroom participation')
})
