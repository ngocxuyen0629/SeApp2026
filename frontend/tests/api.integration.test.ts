/**
 * Drives the real data layer (`src/api/client.ts`) against a running backend, so the UI's idea of the API is
 * checked against the API itself. Skipped unless SEAPP_API points at the backend, e.g.
 *   SEAPP_API=http://localhost:8081/api npx vitest run tests/api.integration.test.ts
 * The backend needs the AI service (offline clarification is enough) and, for the gap steps, an LLM-backed or
 * stubbed M5 engine; steps that depend on it are reported, not faked.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const API = process.env.SEAPP_API
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
})
vi.stubEnv('VITE_API_BASE_URL', API ?? 'http://localhost:0')

describe.skipIf(!API)('frontend data layer against the real backend', () => {
  let client: typeof import('../src/api/client')
  let http: typeof import('../src/api/http')
  let projectId = ''

  beforeAll(async () => {
    http = await import('../src/api/http')
    client = await import('../src/api/client')
    const email = `ui-${Date.now()}@seapp.dev`
    const body = { email, password: 'Secret123!', displayName: 'UI' }
    await http.authRequest('/auth/register', body)
    const auth = await http.authRequest<{ accessToken: string; user: { email: string; displayName: string } }>('/auth/login', { email, password: body.password })
    store.set('seapp.session', JSON.stringify({ token: auth.accessToken, email, name: 'UI' }))
  })

  it('creates a project and opens the clarifying conversation with the idea', async () => {
    const p = await client.createProject('Does AI tutoring improve retention for first-year students?')
    projectId = p.id
    expect(p.currentStage).toBe('clarify')
    const bundle = await client.getProject(projectId)
    expect(bundle).not.toBeNull()
    expect(bundle!.messages.length).toBeGreaterThanOrEqual(2)
    expect(bundle!.messages[0].role).toBe('user')
    expect(bundle!.messages[0].text).toContain('AI tutoring')
    expect(bundle!.messages.some((m) => m.role === 'agent')).toBe(true)
    expect(bundle!.profile.length).toBeGreaterThan(0)
  })

  it('treats an answer during clarification as a clarification turn, not a command', async () => {
    const b = (await client.getProject(projectId))!
    // "idea" would otherwise be routed to "suggest directions"
    const reply = await client.askAgent(b, 'domain=Education and this idea is about students')
    expect(reply.message.role).toBe('agent')
    expect(reply.reload).toBe(true)
    expect(reply.tab).toBeUndefined()
    const after = (await client.getProject(projectId))!
    expect(after.messages.length).toBeGreaterThan(b.messages.length)
  })

  it('asks for papers to be included before comparing', async () => {
    const b = (await client.getProject(projectId))!
    const reply = await client.askAgent(b, 'Compare methods')
    expect(reply.message.text).toMatch(/Include the papers/)
  })

  it('refuses to look for gaps without analysed papers instead of calling the engine', async () => {
    const b = (await client.getProject(projectId))!
    const reply = await client.askAgent(b, 'Show research gaps')
    expect(reply.message.text).toMatch(/analysed papers/)
    expect(reply.message.options).toEqual(['Compare methods'])
  })

  it('reports a missing project as null instead of throwing', async () => {
    expect(await client.getProject('00000000-0000-0000-0000-000000000000')).toBeNull()
  })

  it('reviewGap and selectDirection reject ids that are not in the project', async () => {
    await expect(client.reviewGap(projectId, '00000000-0000-0000-0000-000000000000', 'refuted')).rejects.toBeInstanceOf(http.ApiError)
    await expect(client.selectDirection(projectId, '00000000-0000-0000-0000-000000000000', 'selected')).rejects.toMatchObject({ status: 404 })
  })

  it('does not leak one user\'s project to another', async () => {
    const mine = store.get('seapp.session')!
    const email = `other-${Date.now()}@seapp.dev`
    await http.authRequest('/auth/register', { email, password: 'Secret123!', displayName: 'O' })
    const auth = await http.authRequest<{ accessToken: string }>('/auth/login', { email, password: 'Secret123!' })
    store.set('seapp.session', JSON.stringify({ token: auth.accessToken, email, name: 'O' }))
    expect(await client.getProject(projectId)).toBeNull()
    store.set('seapp.session', mine)
  })
})

/**
 * The same journey through the UI's data layer, with the LLM-backed AI endpoints stubbed:
 *   SEAPP_STUB_ENGINE=1 SEAPP_API=... npx vitest run tests/api.integration.test.ts
 * (the stub answers /papers/analyze and /gaps/generate; clarification is not needed here)
 */
describe.skipIf(!API || !process.env.SEAPP_STUB_ENGINE)('research journey through the data layer (stubbed engine)', () => {
  it('goes from included paper to chosen direction and the stages follow', async () => {
    const http = await import('../src/api/http')
    const client = await import('../src/api/client')
    const email = `journey-${Date.now()}@seapp.dev`
    await http.authRequest('/auth/register', { email, password: 'Secret123!', displayName: 'J' })
    const auth = await http.authRequest<{ accessToken: string }>('/auth/login', { email, password: 'Secret123!' })
    store.set('seapp.session', JSON.stringify({ token: auth.accessToken, email, name: 'J' }))

    const p = await client.createProject({ title: 'Journey', originalIdea: 'Does AI tutoring improve retention?' })
    await http.apiRequest('POST', `/projects/${p.id}/journey/advance`, { stage: 'IDEA_CLARIFICATION', completionNote: 'clear' })
    const paper = await http.apiRequest<{ paper: { id: string } }>('POST', `/projects/${p.id}/papers`, {
      title: 'Tutoring study', abstractText: 'We studied retention.', publicationYear: 2024, sourceProvider: 'openalex',
      externalId: `W${Date.now()}`, authors: ['A'],
    })
    await client.patchPaper(p.id, paper.paper.id, { selection: 'selected' })

    let b = (await client.getProject(p.id))!
    const analysed = await client.askAgent(b, 'Compare methods')
    expect(analysed.tab).toBe('matrix')
    expect(analysed.reload).toBe(true)

    b = (await client.getProject(p.id))!
    expect(b.analyses).toHaveLength(1)
    const gaps = await client.askAgent(b, 'Show research gaps')
    expect(gaps.tab).toBe('gaps')

    b = (await client.getProject(p.id))!
    expect(b.gaps).toHaveLength(1)
    const gap = b.gaps[0]
    expect(gap.status).toBe('candidate')
    expect(gap.type).toBe('Evaluation / Outcome')
    expect(gap.links).toHaveLength(1)
    // every link can be traced to a stored quote and its paper
    const quote = b.evidence.find((e) => e.id === gap.links[0].evidenceId)
    expect(quote?.quote).toBe('Follow-up lasted two weeks.')
    expect(gap.relatedPaperIds).toEqual([paper.paper.id])
    expect(gap.questions).toEqual(['Does retention last 6 months?'])
    expect(b.directions).toHaveLength(1)
    expect(b.directions[0].assessed).toBe(false)
    expect(b.history.length).toBeGreaterThan(0)

    await client.reviewGap(p.id, gap.id, 'evidence_supported')
    await client.selectDirection(p.id, b.directions[0].id, 'selected')
    b = (await client.getProject(p.id))!
    expect(b.gaps[0].status).toBe('evidence_supported')
    expect(b.directions[0].selection).toBe('selected')
    const status = Object.fromEntries(b.project.stages.map((s) => [s.id, s.status]))
    expect(status).toMatchObject({ literature: 'completed', understand: 'completed', gaps: 'completed', validate: 'completed', direction: 'completed' })
  })
})
