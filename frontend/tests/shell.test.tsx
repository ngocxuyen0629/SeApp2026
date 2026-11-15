// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Gap, ProjectBundle, ProjectSummary, StageState } from '../src/types'

const client = vi.hoisted(() => ({
  listProjects: vi.fn(), getProject: vi.fn(), askAgent: vi.fn(), patchPaper: vi.fn(),
  advanceStage: vi.fn(), reviewGap: vi.fn(), selectDirection: vi.fn(), setProfileField: vi.fn(), reviewProfile: vi.fn(),
  confirmProfile: vi.fn(), verifyEvidence: vi.fn(), saveNote: vi.fn(), removePaper: vi.fn(), renameProject: vi.fn(), deleteProject: vi.fn(),
  createProject: vi.fn(), describeError: (e: unknown) => (e instanceof Error ? e.message : 'failed'),
}))
vi.mock('../src/api/client', () => client)
vi.mock('../src/store/auth', () => ({ useAuth: () => ({ user: { name: 'Bob Tran', email: 'bob@x.dev' }, signOut: vi.fn() }) }))

import { Workspace } from '../src/components/layout/Workspace'
import { HomePage } from '../src/features/workspace/HomePage'
import { ProjectPage } from '../src/features/workspace/ProjectPage'

const stages = (done: number): StageState[] => [
  { id: 'idea', status: 'completed' },
  ...(['clarify', 'literature', 'understand', 'gaps', 'validate', 'direction'] as const).map((id, i) => ({ id, status: (i < done ? 'completed' : i === done ? 'in_progress' : 'not_started') as StageState['status'] })),
]
const summary = (id: string, title: string, done = 1): ProjectSummary => ({
  id, title, originalIdea: `${title} idea`, domain: '', currentStage: 'literature', updatedAt: '2026-11-04T10:00:00Z', paperCount: 2, gapCount: 1, stages: stages(done),
})
const gap = (id: string, title: string): Gap => ({
  id, title, description: '', type: 'Context', status: 'candidate', reasoning: '', links: [], relatedPaperIds: [], checks: [], counterSearches: [],
  knownLimitations: [], questions: [], iterations: { used: 1, max: 1 }, updatedAt: 't',
})
const bundleOf = (p: ProjectSummary): ProjectBundle => ({
  project: p, profile: [], profileMeta: null, clarification: null, journey: null, messages: [], papers: [], analyses: [], evidence: [],
  gaps: [gap('g1', 'No long-term data'), gap('g2', 'Missing populations')], directions: [], history: [],
  searchScope: { sources: [], queries: [], ranAt: '', totalRetrieved: 0 },
})

const P1 = summary('p1', 'Sleep and memory')
const P2 = summary('p2', 'AI tutoring', 2)

function app(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Workspace />}>
          <Route path="projects" element={<HomePage />} />
          <Route path="projects/:projectId" element={<ProjectPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
  Element.prototype.scrollIntoView = () => undefined
  client.listProjects.mockResolvedValue([P1, P2])
  client.getProject.mockImplementation(async (id: string) => bundleOf(id === 'p2' ? P2 : P1))
})

describe('workspace frame', () => {
  it('shows the breadcrumb down to the open project and a search box', async () => {
    app('/projects/p1')
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    await waitFor(() => expect(within(crumbs).getByText('Sleep and memory')).toHaveAttribute('aria-current', 'page'))
    expect(within(crumbs).getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects')
    expect(screen.getByLabelText('Search projects')).toBeInTheDocument()
  })

  it('on the dashboard the breadcrumb ends at Projects', async () => {
    app('/projects')
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumbs).getByText('Projects')).toHaveAttribute('aria-current', 'page')
  })

  it('narrows the sidebar list and the dashboard to what is typed, and counts the matches', async () => {
    app('/projects')
    const sidebar = await screen.findByRole('navigation', { name: 'Your projects' })
    await waitFor(() => expect(within(sidebar).getAllByRole('link')).toHaveLength(2))
    await userEvent.type(screen.getByLabelText('Search projects'), 'tutor')
    expect(within(sidebar).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/projects/p2'])
    const catalog = screen.getByRole('region', { name: 'Your projects' })
    expect(within(catalog).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/projects/p2'])
  })

  it('says when the search finds nothing', async () => {
    app('/projects')
    await screen.findByRole('navigation', { name: 'Your projects' })
    await userEvent.type(screen.getByLabelText('Search projects'), 'zzz')
    expect(screen.getAllByText('No project matches your search.').length).toBeGreaterThan(0)
  })

  it('Ctrl+K jumps to the search box', async () => {
    app('/projects')
    await screen.findByRole('navigation', { name: 'Your projects' })
    await userEvent.keyboard('{Control>}k{/Control}')
    expect(screen.getByLabelText('Search projects')).toHaveFocus()
  })

  it('collapses and expands the sidebar without losing project navigation or keyboard focus', async () => {
    app('/projects/p1?tab=gaps')
    const nav = await screen.findByRole('tablist', { name: 'Results', exact: true })
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' })
    expect(toggle.closest('#workspace-sidebar')).not.toBeNull()
    expect(toggle.closest('header')).toBeNull()
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    expect(toggle).toHaveFocus()
    expect(toggle).toHaveAccessibleName('Expand sidebar')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('complementary', { name: 'Workspace sidebar' })).toHaveAttribute('data-collapsed', 'true')
    const workspaceNav = screen.getByRole('navigation', { name: 'Workspace', exact: true })
    for (const link of within(workspaceNav).getAllByRole('link')) {
      expect(link).toHaveAttribute('aria-label', link.getAttribute('title'))
    }
    await userEvent.click(within(nav).getByRole('tab', { name: /^Compare/ }))
    expect(within(nav).getByRole('tab', { name: /^Compare/ })).toHaveAttribute('aria-selected', 'true')
    const projects = screen.getByRole('navigation', { name: 'Your projects' })
    await userEvent.click(within(projects).getByRole('link', { name: P2.title }))
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText(P2.title)).toBeInTheDocument())
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAccessibleName('Collapse sidebar')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

  it('keeps the mobile drawer independent from desktop collapse and closes after picking a project', async () => {
    app('/projects/p1')
    const nav = await screen.findByRole('navigation', { name: 'Your projects' })
    await userEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByRole('button', { name: 'Close menu', expanded: true })).toHaveAttribute('aria-controls', 'workspace-sidebar')
    await userEvent.click(await within(nav).findByRole('link', { name: P2.title }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false'))
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('project page in the frame', () => {
  it('hides and restores results without unmounting its content, restoring keyboard focus', async () => {
    app('/projects/p1?tab=gaps')
    const hide = await screen.findByRole('button', { name: 'Hide results' })
    const gaps = screen.getByRole('list', { name: 'Candidate gaps' })
    await userEvent.click(hide)
    expect(screen.getByRole('button', { name: 'Show results' })).toHaveFocus()
    expect(gaps).toBeInTheDocument()
    expect(gaps.closest('#project-results')).toHaveClass('lg:!hidden')
    await userEvent.click(screen.getByRole('button', { name: 'Show results' }))
    expect(gaps.closest('#project-results')).not.toHaveClass('lg:!hidden')
    expect(hide).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Expand', exact: true }))
    expect(screen.getByRole('region', { name: 'Chat', exact: true })).toHaveClass('lg:!hidden')
    await userEvent.click(screen.getByRole('button', { name: 'Show chat', exact: true }))
    expect(screen.getByRole('region', { name: 'Chat', exact: true })).not.toHaveClass('lg:!hidden')
  })

  it('resizes with keyboard controls, clamps both limits and resets on double click', async () => {
    app('/projects/p1')
    const divider = await screen.findByRole('separator', { name: 'Chat and results width' })
    expect(divider).toHaveAttribute('aria-valuenow', '45')
    expect(screen.getByRole('button', { name: 'More chat space' })).not.toBeVisible()
    await userEvent.click(screen.getByText('Layout', { exact: true }))
    await userEvent.click(screen.getByRole('button', { name: 'More chat space' }))
    expect(divider).toHaveAttribute('aria-valuenow', '47')
    await userEvent.click(screen.getByRole('button', { name: 'More results space' }))
    expect(divider).toHaveAttribute('aria-valuenow', '45')
    await userEvent.keyboard('{Escape}')
    expect(screen.getByText('Layout', { exact: true }).closest('summary')).toHaveFocus()
    expect(screen.getByRole('button', { name: 'More chat space' })).not.toBeVisible()
    divider.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(divider).toHaveAttribute('aria-valuenow', '47')
    await userEvent.keyboard('{ArrowLeft}')
    expect(divider).toHaveAttribute('aria-valuenow', '45')
    await userEvent.keyboard('{Home}{ArrowLeft}')
    expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemin'))
    await userEvent.keyboard('{End}{ArrowRight}')
    expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemax'))
    await userEvent.dblClick(divider)
    expect(divider).toHaveAttribute('aria-valuenow', '45')
  })

  it('keeps the selected results tab when hidden and restored', async () => {
    app('/projects/p1?tab=gaps')
    await userEvent.click(await screen.findByRole('button', { name: 'Hide results' }))
    await userEvent.click(screen.getByRole('button', { name: 'Show results' }))
    expect(screen.queryByRole('button', { name: 'Show results' })).toBeNull()
    expect(screen.getByRole('list', { name: 'Candidate gaps' }).closest('#project-results')).not.toHaveClass('lg:!hidden')
  })
  it('keeps one set of research tabs, with counts, and no duplicate sidebar sections', async () => {
    app('/projects/p1')
    const nav = await screen.findByRole('tablist', { name: 'Results', exact: true })
    const names = within(nav).getAllByRole('tab').map((b) => b.textContent)
    expect(names.map((n) => n?.replace(/\d+$/, ''))).toEqual(['Profile', 'Papers', 'Compare', 'Gaps', 'Directions', 'Activity'])
    expect(within(nav).getByRole('tab', { name: /Gaps/ })).toHaveTextContent('2')
    expect(screen.queryByRole('navigation', { name: 'This project' })).toBeNull()
  })

  it('opens the tab named in the address and marks the results tab', async () => {
    app('/projects/p1?tab=gaps')
    const nav = await screen.findByRole('tablist', { name: 'Results', exact: true })
    expect(within(nav).getByRole('tab', { name: /Gaps/ })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByRole('list', { name: 'Candidate gaps' })).toBeInTheDocument()
  })

  it('switches the tab in results', async () => {
    app('/projects/p1?tab=gaps')
    const nav = await screen.findByRole('tablist', { name: 'Results', exact: true })
    await userEvent.click(within(nav).getByRole('tab', { name: /Activity/ }))
    expect(within(nav).getByRole('tab', { name: /Activity/ })).toHaveAttribute('aria-selected', 'true')
    expect(within(nav).getByRole('tab', { name: /Gaps/ })).toHaveAttribute('aria-selected', 'false')
  })

  it('falls back to Papers for an unknown tab', async () => {
    app('/projects/p1?tab=nonsense')
    const nav = await screen.findByRole('tablist', { name: 'Results', exact: true })
    expect(within(nav).getByRole('tab', { name: /Papers/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('takes the project sections away when the user goes back to the dashboard', async () => {
    app('/projects/p1')
    await screen.findByRole('tablist', { name: 'Results', exact: true })
    await userEvent.click(screen.getByRole('link', { name: 'Workspace' }))
    await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Results', exact: true })).toBeNull())
  })

  it('keeps the project heading for screen readers and actions next to the breadcrumb instead of a large header', async () => {
    app('/projects/p2')
    expect(await screen.findByRole('heading', { level: 1, name: 'AI tutoring' })).toHaveClass('sr-only')
    expect(screen.queryByText('AI tutoring idea')).toBeNull()
    const trigger = await screen.findByLabelText('Project actions')
    expect(trigger.closest('#project-actions')).not.toBeNull()
    await userEvent.click(trigger)
    expect(screen.getByRole('button', { name: 'Rename project' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Delete project' })).toBeVisible()
  })
})
