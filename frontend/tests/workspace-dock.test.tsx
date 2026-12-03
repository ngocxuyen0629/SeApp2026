// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceDock } from '../src/features/workspace/WorkspaceDock'
import type { Journey, JourneyStep } from '../src/types'

beforeEach(() => localStorage.clear())
function Tool({ name }: { name: string }) {
  const [text, setText] = useState('')
  return <input aria-label={`${name} filter`} value={text} onChange={(e) => setText(e.target.value)} />
}
const dock = (requested = '', onNavigate = vi.fn()) => render(
  <WorkspaceDock requested={requested} onNavigate={onNavigate} toolbar={<button>Progress</button>} renderTool={(tab) => <Tool name={tab} />} />,
)
const pick = (name: string) => userEvent.click(screen.getByRole('button', { name: `Open ${name}` }))
const nav = () => screen.getByRole('navigation', { name: 'Project views' })

it('starts on Overview, has no Chat view, and shows one view at a time', async () => {
  dock()
  expect(screen.getByRole('button', { name: 'Open Overview' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByLabelText('overview filter')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull()
  expect(within(nav()).getAllByRole('button')[0]).toHaveAccessibleName('Open Overview')

  await pick('Clarify')
  expect(screen.getByLabelText('profile filter')).toBeVisible()
  expect(screen.getByLabelText('overview filter')).not.toBeVisible()

  await pick('Papers')
  expect(screen.getByLabelText('papers filter')).toBeVisible()
  expect(screen.getByLabelText('profile filter')).not.toBeVisible()
  expect(screen.getByRole('button', { name: 'Open Papers' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Open Clarify' })).toHaveAttribute('aria-pressed', 'false')

  await pick('Compare')
  expect(screen.getByLabelText('matrix filter')).toBeVisible()
  expect(screen.getByLabelText('papers filter')).not.toBeVisible()
})

it('has a single set of view buttons: no second tab strip, close buttons or hide toggle', async () => {
  dock()
  await pick('Papers')
  await pick('Gaps')
  expect(screen.queryByRole('tablist')).toBeNull()
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.queryByRole('button', { name: /^Close / })).toBeNull()
  expect(screen.queryByRole('button', { name: /Hide tools|Show tools/ })).toBeNull()
  expect(within(nav()).getAllByRole('button')).toHaveLength(7)
  expect(within(nav()).getByRole('button', { name: 'Open Evidence' })).toBeInTheDocument()
  expect(within(nav()).queryByRole('button', { name: 'Open Activity' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open Activity' })).toBeInTheDocument()
})

it('keeps each view mounted, with its state, while switching views', async () => {
  dock('profile')
  await userEvent.type(screen.getByLabelText('profile filter'), 'Draft')
  await pick('Papers')
  await userEvent.type(screen.getByLabelText('papers filter'), 'RCT')
  await pick('Clarify')
  expect(screen.getByLabelText('profile filter')).toHaveValue('Draft')
  await pick('Papers')
  expect(screen.getByLabelText('papers filter')).toHaveValue('RCT')
})

it('pressing the selected view again keeps it on screen', async () => {
  dock()
  await pick('Gaps')
  await pick('Gaps')
  expect(screen.getByLabelText('gaps filter')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Open Gaps' })).toHaveAttribute('aria-pressed', 'true')
})

it('reports each choice so the address follows it', async () => {
  const onNavigate = vi.fn()
  dock('', onNavigate)
  await pick('Directions')
  await pick('Clarify')
  expect(onNavigate.mock.calls).toEqual([['directions'], ['profile']])
})

it('opens the requested view from the address and follows later address changes', () => {
  const props = { onNavigate: vi.fn(), renderTool: (tab: string) => <Tool name={tab} /> }
  const view = render(<WorkspaceDock requested="gaps" {...props} />)
  expect(screen.getByLabelText('gaps filter')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Open Gaps' })).toHaveAttribute('aria-pressed', 'true')
  view.rerender(<WorkspaceDock requested="matrix" {...props} />)
  expect(screen.getByLabelText('matrix filter')).toBeVisible()
  view.rerender(<WorkspaceDock requested="" {...props} />)
  expect(screen.getByRole('button', { name: 'Open Overview' })).toHaveAttribute('aria-pressed', 'true')
})

it('falls back to Overview for an unknown or old address value', () => {
  dock('chat')
  expect(screen.getByRole('button', { name: 'Open Overview' })).toHaveAttribute('aria-pressed', 'true')
})

it('keeps the progress control in the same toolbar as the views', () => {
  dock()
  expect(nav().closest('.workspace-toolbar')).toContainElement(screen.getByRole('button', { name: 'Progress' }))
})

it('marks done tabs with a check and the current tab with a progress ring that counts Gaps\' two steps', () => {
  const step = (id: JourneyStep['id'], status: JourneyStep['status']): JourneyStep => ({ id, status, unlocked: true, canComplete: false, blockedReason: null })
  const journey: Journey = {
    current: 'validate', percent: 50, hint: '',
    steps: [step('clarify', 'completed'), step('literature', 'completed'), step('understand', 'completed'),
      step('gaps', 'completed'), step('validate', 'in_progress'), step('direction', 'not_started')],
  }
  render(<WorkspaceDock requested="" journey={journey} onNavigate={vi.fn()} renderTool={(tab) => <Tool name={tab} />} />)
  expect(screen.getByRole('button', { name: 'Open Papers, done' })).toBeInTheDocument()
  const gaps = screen.getByRole('button', { name: 'Open Gaps, current step, 1 of 2 steps done' })
  expect(gaps.querySelectorAll('svg.dock-mark-current path')).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Open Directions' })).toBeInTheDocument()
})
