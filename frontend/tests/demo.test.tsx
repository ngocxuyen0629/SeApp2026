// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectBundle } from '../src/types'

type Client = typeof import('../src/api/client')

/** A fresh sample store for every test: the data lives in module state. */
async function load(): Promise<Client> {
  vi.resetModules()
  localStorage.setItem('seapp.demo', '1')
  return import('../src/api/client')
}

beforeEach(() => { localStorage.clear(); window.history.replaceState({}, '', '/') })

describe('sample mode switch', () => {
  it('still lets a sample-mode visitor reach the sign-in form', async () => {
    vi.resetModules()
    localStorage.setItem('seapp.demo', '1')
    window.history.replaceState({}, '', '/login')
    const { default: App } = await import('../src/App')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expect(window.location.pathname).toBe('/login')
  })

  it('does not treat the sample user as signed in on the landing page', async () => {
    vi.resetModules()
    localStorage.setItem('seapp.demo', '1')
    window.history.replaceState({}, '', '/')
    // jsdom has no media queries or intersection observer; the landing page's motion needs both.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
    const { default: App } = await import('../src/App')
    render(<App />)
    expect(await screen.findByRole('link', { name: 'Sign in to start' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Open your workspace/ })).toBeNull()
    expect(screen.getAllByRole('link', { name: 'Back to sample data' }).length).toBeGreaterThan(0)
    vi.unstubAllGlobals()
  })

  it('opens the workspace from /demo without a reload or a sign-in', async () => {
    vi.resetModules()
    window.history.replaceState({}, '', '/demo')
    const { default: App } = await import('../src/App')
    render(<App />)
    await vi.waitFor(() => expect(window.location.pathname).toBe('/projects'))
    expect(localStorage.getItem('seapp.demo')).toBe('1')
  })

  it('is off by default and on after /demo or ?demo=1', async () => {
    vi.resetModules()
    const demo = await import('../src/api/demo')
    expect(demo.demoEnabled()).toBe(false)
    window.history.replaceState({}, '', '/?demo=1')
    expect(demo.demoEnabled()).toBe(true)
    window.history.replaceState({}, '', '/?demo=0')
    expect(demo.demoEnabled()).toBe(false)
  })

  it('never answers from sample data when it is off', async () => {
    vi.resetModules()
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetchMock)
    const client = await import('../src/api/client')
    await expect(client.listProjects()).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('gives sample mode its own user so the workspace opens without signing in, and signing out leaves it', async () => {
    vi.resetModules()
    localStorage.setItem('seapp.demo', '1')
    const { AuthProvider, useAuth } = await import('../src/store/auth')
    let api!: ReturnType<typeof useAuth>
    function Probe() { api = useAuth(); return <p>{api.user?.name ?? 'signed out'}</p> }
    render(<AuthProvider><Probe /></AuthProvider>)
    expect(screen.getByText('Demo researcher')).toBeInTheDocument()
    act(() => api.signOut())
    expect(screen.getByText('signed out')).toBeInTheDocument()
    expect(localStorage.getItem('seapp.demo')).toBeNull()
  })
})

describe('sample projects', () => {
  it('lists five projects at different stages, newest first, with counts that match their contents', async () => {
    const c = await load()
    const list = await c.listProjects()
    expect(list).toHaveLength(5)
    expect([...list].map((p) => p.updatedAt)).toEqual([...list].map((p) => p.updatedAt).sort().reverse())
    for (const p of list) {
      const b = (await c.getProject(p.id))!
      expect(p.paperCount).toBe(b.papers.length)
      expect(p.gapCount).toBe(b.gaps.length)
    }
    expect(new Set(list.map((p) => p.currentStage)).size).toBeGreaterThan(2)
  })

  it('has one fully populated project with every tab filled', async () => {
    const c = await load()
    const b = (await c.getProject('demo'))!
    expect(b.papers.length).toBeGreaterThanOrEqual(6)
    expect(b.analyses.length).toBeGreaterThanOrEqual(4)
    expect(b.evidence.length).toBeGreaterThanOrEqual(8)
    expect(b.gaps.length).toBeGreaterThanOrEqual(3)
    expect(b.directions.length).toBeGreaterThanOrEqual(2)
    expect(b.history.length).toBeGreaterThanOrEqual(5)
    expect(b.profile.length).toBeGreaterThanOrEqual(8)
    expect(b.messages.length).toBeGreaterThanOrEqual(4)
    // the gaps cover every status the UI can show
    expect(new Set(b.gaps.map((g) => g.status)).size).toBeGreaterThanOrEqual(3)
  })

  it('returns null for an unknown project and hands out copies, not the stored objects', async () => {
    const c = await load()
    expect(await c.getProject('nope')).toBeNull()
    const a = (await c.getProject('demo'))!
    a.papers[0].title = 'changed locally'
    expect((await c.getProject('demo'))!.papers[0].title).not.toBe('changed locally')
  })
})

describe('changes made on screen in sample mode', () => {
  const get = async (c: Client, id = 'demo'): Promise<ProjectBundle> => (await c.getProject(id))!

  it('keeps paper choices, notes, removals, renames and deletes until reload', async () => {
    const c = await load()
    const first = (await get(c)).papers[0]
    await c.patchPaper('demo', first.id, { selection: 'excluded', readStatus: 'read' })
    await c.saveNote('demo', first.id, 'my note')
    let b = await get(c)
    expect(b.papers[0]).toMatchObject({ selection: 'excluded', readStatus: 'read', note: 'my note' })
    await c.removePaper('demo', first.id)
    expect((await get(c)).papers.some((p) => p.id === first.id)).toBe(false)
    await c.renameProject('demo', 'Renamed')
    expect((await get(c)).project.title).toBe('Renamed')
    await c.deleteProject('broad')
    expect(await c.getProject('broad')).toBeNull()
    expect((await c.listProjects()).some((p) => p.id === 'broad')).toBe(false)
  })

  it('records a verdict on a gap and a quote check', async () => {
    const c = await load()
    const b = await get(c)
    const gap = b.gaps.find((g) => g.status === 'candidate' || g.status === 'needs_verification')!
    await c.reviewGap('demo', gap.id, 'refuted')
    expect((await get(c)).gaps.find((g) => g.id === gap.id)!.status).toBe('refuted')
    await c.verifyEvidence('demo', b.evidence[0].id, 'rejected')
    expect((await get(c)).evidence[0].verification).toBe('rejected')
  })

  it('allows only one chosen direction', async () => {
    const c = await load()
    const dirs = (await get(c)).directions
    await c.selectDirection('demo', dirs[0].id, 'selected')
    await c.selectDirection('demo', dirs[1].id, 'selected')
    const after = (await get(c)).directions
    expect(after.filter((d) => d.selection === 'selected').map((d) => d.id)).toEqual([dirs[1].id])
  })

  it('offers "mark done" for a step only when its real condition holds, then moves on', async () => {
    const c = await load()
    let b = await get(c)
    const step = (id: string) => b.journey!.steps.find((s) => s.id === id)!
    expect(b.journey!.current).toBe('validate')
    expect(step('validate').canComplete).toBe(true) // a gap has been decided
    await c.advanceStage('demo', 'validate')
    b = await get(c)
    expect(step('validate').status).toBe('completed')
    expect(b.journey!.current).toBe('direction')
    expect(step('direction').canComplete).toBe(false) // nothing chosen yet
    await c.selectDirection('demo', b.directions[0].id, 'selected')
    b = await get(c)
    expect(step('direction').canComplete).toBe(true)
  })

  it('walks the profile from unconfirmed to confirmed: edit, read, confirm, and the journey moves on', async () => {
    const c = await load()
    let b = await get(c, 'broad')
    expect(b.profileMeta!.blocking).toEqual(['UNCONFIRMED:topic', 'MISSING:domain', 'MISSING:research_problem'])
    await c.reviewProfile('broad', 1)
    expect((await get(c, 'broad')).profileMeta!.canConfirm).toBe(false) // read, but still incomplete

    for (const key of ['topic', 'domain', 'research_problem']) await c.setProfileField('broad', key, `my ${key}`)
    b = await get(c, 'broad')
    expect(b.profileMeta!.blocking).toEqual([])
    expect(b.profileMeta!.lastReviewedVersion).toBeNull() // editing invalidates the earlier read
    expect(b.profileMeta!.canConfirm).toBe(false)
    expect(b.profile.find((f) => f.key === 'domain')).toMatchObject({ value: 'my domain', status: 'confirmed', source: 'user' })

    await c.reviewProfile('broad', 1)
    expect((await get(c, 'broad')).profileMeta!.canConfirm).toBe(true)
    await c.confirmProfile('broad', 1)
    b = await get(c, 'broad')
    expect(b.profileMeta!.status).toBe('CLARIFIED')
    expect(b.journey!.current).toBe('literature')
  })

  it('starts a new project with the idea and its first question', async () => {
    const c = await load()
    const p = await c.createProject('Does sleep help memory?')
    const b = (await c.getProject(p.id))!
    expect(b.project.title).toBe('Does sleep help memory?')
    expect(b.messages.map((m) => m.role)).toEqual(['user', 'agent'])
    expect(b.messages[1].options?.length).toBeGreaterThan(1)
    expect(b.journey!.current).toBe('clarify')
    expect(b.papers).toEqual([])
    expect((await c.listProjects())[0].id).toBe(p.id)
  })

  it('answers in canned lines that say they are sample data and never calls a model', async () => {
    const c = await load()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const b = await get(c)
    for (const [text, tab] of [['Find papers', 'papers'], ['Compare methods', 'matrix'], ['Show research gaps', 'gaps'], ['Suggest directions', 'directions']] as const) {
      const r = await c.askAgent(b, text)
      expect(r.tab).toBe(tab)
      expect(r.message.text).toMatch(/Sample data/)
    }
    const fresh = await c.createProject('Another idea')
    const reply = await c.askAgent((await get(c, fresh.id)), 'University students')
    expect(reply.reload).toBe(true)
    expect(reply.message.options?.length).toBeGreaterThan(1)
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
