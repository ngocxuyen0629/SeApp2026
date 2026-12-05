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

function renderHome(projects: ProjectSummary[] | null, refresh = vi.fn(), query = '') {
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route element={<Outlet context={{ projects, refresh, query, setProjectTitle: vi.fn() }} />}>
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
    expect(steps[2]).toHaveTextContent(/Compare papers.*In progress/)
    expect(steps[2]).toHaveAttribute('aria-current', 'step')
    expect(steps[5]).toHaveTextContent(/Choose direction.*Not started/)
  })

  it('becomes a set of buttons when a handler is given, naming each step and its state', async () => {
    const onSelect = vi.fn()
    render(<StageStepper items={items} currentId="understand" onSelect={onSelect} />)
    await userEvent.click(screen.getByRole('button', { name: 'Find papers, done' }))
    expect(onSelect).toHaveBeenCalledWith('literature')
    expect(screen.getByRole('button', { name: 'Find gaps, not started' })).toBeInTheDocument()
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

  it('with no projects it still shows the overview, with zeros, and the new-idea card', () => {
    renderHome([])
    expect(screen.getByLabelText('Your research idea')).toBeInTheDocument()
    expect(screen.getByText('Your projects')).toBeInTheDocument()
    expect(screen.getByText('Papers found').closest('div')!.parentElement!).toHaveTextContent('0')
    expect(screen.getByRole('button', { name: /New project/ })).toBeInTheDocument()
    expect(screen.queryByText('No projects match this filter.')).toBeNull()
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
    expect(within(featured).getByText(/Step 3 of 6 · Compare papers/)).toBeInTheDocument()
    expect(within(featured).getByRole('link', { name: /Open project/ })).toHaveAttribute('href', '/projects/p2')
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
    const catalog = within(screen.getByRole('region', { name: 'Your projects' }))
    const finished = catalog.getByRole('link', { name: /Pair programming/ })
    expect(finished).toHaveTextContent('Finished')
    expect(finished).toHaveTextContent('6/6 steps')
    expect(catalog.getByRole('link', { name: /Sleep and memory/ })).toHaveTextContent('1/6 steps')
  })

  it('starts a project from the idea and goes to it', async () => {
    client.createProject.mockResolvedValue({ id: 'new1' })
    const refresh = renderHome(projects)
    await userEvent.type(screen.getByLabelText('Your research idea'), 'Does sleep help memory?')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(client.createProject).toHaveBeenCalledWith('Does sleep help memory?', true)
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

describe('HomePage: search, sort, layout and what is waiting', () => {
  const projects = [
    project('p1', 'Sleep and memory', 1, { updatedAt: '2026-11-03T10:00:00Z', domain: 'Psychology' }),
    project('p2', 'AI tutoring', 2, { updatedAt: '2026-11-04T10:00:00Z' }),
    project('p3', 'Pair programming', 6, { updatedAt: '2026-11-01T10:00:00Z' }),
    project('p4', 'Zebra study', 4, { updatedAt: '2026-10-30T10:00:00Z' }),
  ]
  const links = () => within(screen.getByRole('region', { name: 'Your projects' })).getAllByRole('link').map((a) => a.getAttribute('href'))

  it('narrows the list to what was typed in the search box, by title or field', () => {
    renderHome(projects, vi.fn(), 'psych')
    expect(links()).toEqual(['/projects/p1'])
    expect(screen.getByText(/1 matching/)).toBeInTheDocument()
  })

  it('says so when nothing matches', () => {
    renderHome(projects, vi.fn(), 'quantum')
    expect(screen.getByText('No project matches your search.')).toBeInTheDocument()
  })

  it('sorts by progress or title', async () => {
    renderHome(projects)
    await userEvent.selectOptions(screen.getByLabelText('Sort'), 'progress')
    expect(links()).toEqual(['/projects/p3', '/projects/p4', '/projects/p2', '/projects/p1'])
    await userEvent.selectOptions(screen.getByLabelText('Sort'), 'title')
    expect(links()).toEqual(['/projects/p2', '/projects/p3', '/projects/p1', '/projects/p4'])
  })

  it('switches to a list with one row per project', async () => {
    renderHome(projects)
    expect(screen.queryByRole('button', { name: /New research idea/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Grid layout' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'List layout' }))
    expect(screen.getByRole('button', { name: 'List layout' })).toHaveAttribute('aria-pressed', 'true')
    expect(links()).toHaveLength(4)
    expect(screen.queryByText('New research idea')).toBeNull()
  })

  it('lists what is waiting in unfinished projects with the next thing to do, and hides it while searching', () => {
    const { unmount } = render(<span />)
    unmount()
    renderHome(projects)
    const waiting = screen.getByRole('region', { name: 'What is waiting for you' })
    expect(within(waiting).getAllByRole('link')).toHaveLength(3) // p3 is finished, so the three others
    expect(within(waiting).getByText('Compare the included papers to see what each one reports.')).toBeInTheDocument()
  })

  it('does not show the waiting section while a search is active', () => {
    renderHome(projects, vi.fn(), 'sleep')
    expect(screen.queryByRole('region', { name: 'What is waiting for you' })).toBeNull()
  })

  it('notes how many papers and gaps a project has under the matching steps', () => {
    renderHome([project('p1', 'Rich', 3, { paperCount: 24, gapCount: 1 })])
    const featured = screen.getByRole('region', { name: 'Continue where you left off' })
    // once in the project's facts and once under the step it belongs to
    expect(within(featured).getAllByText('24 papers')).toHaveLength(2)
    expect(within(featured).getAllByText('1 gap')).toHaveLength(2)
    expect(within(featured).getByText('Overall progress: 50%')).toBeInTheDocument()
    expect(within(featured).getByRole('link', { name: /Activity/ })).toHaveAttribute('href', '/projects/p1?tab=activity')
  })
})
