// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSummary, StageState, StageStatus } from '../src/types'

const client = vi.hoisted(() => ({ createProject: vi.fn() }))
vi.mock('../src/api/client', () => client)
vi.mock('../src/store/auth', () => ({ useAuth: () => ({ user: { name: 'Bob Tran', email: 'bob@x.dev' } }) }))

import { StageStepper } from '../src/components/StageStepper'
import { HomePage } from '../src/features/workspace/HomePage'
import { JOURNEY, progressOf, stepperItems } from '../src/lib/progress'

const order = JOURNEY
const stagesWith = (done: number): StageState[] => [
  { id: 'idea', status: 'completed' },
  ...order.map((id, i) => ({ id, status: (i < done ? 'completed' : i === done ? 'in_progress' : 'not_started') as StageStatus })),
]
const project = (id: string, title: string, done: number, over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id, title, originalIdea: `${title} idea`, domain: '', currentStage: order[Math.min(done, 5)], updatedAt: '2026-11-04T10:00:00Z',
  paperCount: 0, gapCount: 0, stages: stagesWith(done), ...over,
})

function renderHome(projects: ProjectSummary[] | null, refresh = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route element={<Outlet context={{ projects, refresh }} />}>
          <Route path="projects" element={<HomePage />} />
          <Route path="projects/:id" element={<p>Project page</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
  return refresh
}

beforeEach(() => { vi.clearAllMocks() })

describe('progress helpers', () => {
  it('counts finished steps out of the six and names the step in progress', () => {
    const p = progressOf(project('a', 'A', 2))
    expect(p).toMatchObject({ done: 2, total: 6, percent: 33, finished: false })
    expect(p.current?.id).toBe('understand')
  })

  it('a project with every step done is finished and has no current step', () => {
    const p = progressOf(project('a', 'A', 6))
    expect(p).toMatchObject({ done: 6, percent: 100, finished: true, current: null })
  })

  it('treats a missing stage as not started', () => {
    expect(progressOf(project('a', 'A', 0, { stages: [] }))).toMatchObject({ done: 0, percent: 0 })
    expect(stepperItems(project('a', 'A', 0, { stages: [] })).every((s) => s.status === 'not_started')).toBe(true)
  })
})

describe('StageStepper', () => {
  const items = stepperItems(project('a', 'A', 2))

  it('shows six numbered steps with their state in words', () => {
    render(<StageStepper items={items} currentId="understand" />)
    const steps = screen.getAllByRole('listitem')
    expect(steps).toHaveLength(6)
    expect(steps[0]).toHaveTextContent(/Clarify.*Done/)
    expect(steps[2]).toHaveTextContent(/Understand.*In progress/)
    expect(steps[2]).toHaveAttribute('aria-current', 'step')
    expect(steps[5]).toHaveTextContent(/Directions.*Waiting/)
  })

  it('becomes a set of buttons when a handler is given, naming each step and its state', async () => {
    const onSelect = vi.fn()
    render(<StageStepper items={items} currentId="understand" onSelect={onSelect} />)
    await userEvent.click(screen.getByRole('button', { name: 'Find papers: done' }))
    expect(onSelect).toHaveBeenCalledWith('literature')
    expect(screen.getByRole('button', { name: 'Gaps: waiting' })).toBeInTheDocument()
  })

  it('is not interactive without a handler', () => {
    render(<StageStepper items={items} />)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })
})

describe('HomePage', () => {
  const projects = [
    project('p1', 'Sleep and memory', 1, { updatedAt: '2026-11-03T10:00:00Z', paperCount: 7, gapCount: 2 }),
    project('p2', 'AI tutoring', 2, { updatedAt: '2026-11-04T10:00:00Z', paperCount: 12, gapCount: 3 }),
    project('p3', 'Pair programming', 6, { updatedAt: '2026-11-01T10:00:00Z', paperCount: 31, gapCount: 5 }),
  ]

  it('with no projects it is just the idea box', () => {
    renderHome([])
    expect(screen.getByLabelText('Your research idea')).toBeInTheDocument()
    expect(screen.queryByText('Your projects')).toBeNull()
    expect(screen.queryByText('Papers found')).toBeNull()
  })

  it('adds up the real numbers across projects', () => {
    renderHome(projects)
    const stat = (label: string) => screen.getByText(label).closest('div')!.parentElement!
    expect(stat('Projects')).toHaveTextContent('3')
    expect(stat('Projects')).toHaveTextContent('2 in progress')
    expect(stat('Papers found')).toHaveTextContent('50')
    expect(stat('Gaps proposed')).toHaveTextContent('10')
    // (1 + 2 + 6 steps done) of 18
    expect(stat('Average progress')).toHaveTextContent('50%')
  })

  it('offers the most recently updated project first, with a way in', () => {
    renderHome(projects)
    const featured = screen.getByRole('region', { name: 'Continue where you left off' })
    expect(within(featured).getByText('AI tutoring')).toBeInTheDocument()
    expect(within(featured).getByText(/Step 3 of 6 · Understand/)).toBeInTheDocument()
    expect(within(featured).getByRole('link', { name: /Open workspace/ })).toHaveAttribute('href', '/projects/p2')
  })

  it('lists every project newest first and filters by finished or not', async () => {
    renderHome(projects)
    const list = () => within(screen.getByRole('region', { name: 'Your projects' })).getAllByRole('link').map((a) => a.getAttribute('href'))
    expect(list()).toEqual(['/projects/p2', '/projects/p1', '/projects/p3'])

    await userEvent.click(screen.getByRole('tab', { name: /Finished/ }))
    expect(list()).toEqual(['/projects/p3'])
    await userEvent.click(screen.getByRole('tab', { name: /In progress/ }))
    expect(list()).toEqual(['/projects/p2', '/projects/p1'])
  })

  it('shows progress on each card and labels a finished project as finished', () => {
    renderHome(projects)
    const finished = screen.getByRole('link', { name: /Pair programming/ })
    expect(finished).toHaveTextContent('Finished')
    expect(finished).toHaveTextContent('6/6 steps')
    expect(screen.getByRole('link', { name: /Sleep and memory/ })).toHaveTextContent('1/6 steps')
  })

  it('starts a project from the idea and goes to it', async () => {
    client.createProject.mockResolvedValue({ id: 'new1' })
    const refresh = renderHome(projects)
    await userEvent.type(screen.getByLabelText('Your research idea'), 'Does sleep help memory?')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(client.createProject).toHaveBeenCalledWith('Does sleep help memory?')
    expect(await screen.findByText('Project page')).toBeInTheDocument()
    expect(refresh).toHaveBeenCalled()
  })

  it('does not start on an empty idea and keeps the text when starting fails', async () => {
    client.createProject.mockRejectedValue(new Error('down'))
    renderHome(projects)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Your research idea'), 'Keep me')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByLabelText('Your research idea')).toHaveValue('Keep me')
    expect(screen.queryByText('Project page')).toBeNull()
  })

  it('puts an example into the box', async () => {
    renderHome(projects)
    await userEvent.click(screen.getByRole('button', { name: 'Effects of sleep on memory in teenagers' }))
    expect(screen.getByLabelText('Your research idea')).toHaveValue('Effects of sleep on memory in teenagers')
  })

  it('focuses the idea box on arrival', () => {
    renderHome(projects)
    expect(screen.getByLabelText('Your research idea')).toHaveFocus()
  })
})
