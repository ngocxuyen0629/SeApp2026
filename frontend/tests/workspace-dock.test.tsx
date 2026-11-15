// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceDock } from '../src/features/workspace/WorkspaceDock'
import { emptyDock, readDock } from '../src/features/workspace/dockLayout'

beforeEach(() => localStorage.clear())
function Tool({ name }: { name: string }) {
  const [text, setText] = useState('')
  return <input aria-label={`${name} filter`} value={text} onChange={(e) => setText(e.target.value)} />
}
const dock = (projectId = 'fixture') => render(<WorkspaceDock projectId={projectId} requested="" defaultUnderstand={false} onNavigate={vi.fn()} renderTool={(tab) => <Tool name={tab} />}><textarea aria-label="Chat draft" /></WorkspaceDock>)

it('preserves filters and chat drafts through tab switching, hiding and closing', async () => {
  dock()
  await userEvent.type(screen.getByLabelText('Chat draft'), 'Draft')
  await userEvent.click(screen.getByRole('tab', { name: 'Open Papers' }))
  await userEvent.type(screen.getByLabelText('papers filter'), 'RCT')
  await userEvent.click(screen.getByRole('tab', { name: 'Open Understand' }))
  expect(screen.getAllByRole('tablist')).toHaveLength(1)
  await userEvent.click(screen.getByRole('tab', { name: 'Open Papers' }))
  expect(screen.getByLabelText('papers filter')).toHaveValue('RCT')
  await userEvent.click(screen.getByRole('button', { name: 'Hide tools', exact: true }))
  expect(screen.queryByRole('tabpanel')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Show tools' }))
  await userEvent.click(screen.getByRole('button', { name: 'Close Papers' }))
  await userEvent.click(screen.getByRole('tab', { name: 'Open Papers' }))
  expect(screen.getByLabelText('papers filter')).toHaveValue('RCT')
  expect(screen.getByLabelText('Chat draft')).toHaveValue('Draft')
})

it('restores project-specific tabs and rejects corrupt or unknown saved values', async () => {
  const view = dock()
  await userEvent.click(screen.getByRole('tab', { name: 'Open Papers' }))
  view.unmount()
  const restored = dock()
  expect(screen.getByRole('tab', { name: 'Open Papers' })).toHaveAttribute('aria-selected', 'true')
  restored.unmount(); dock('another-project')
  expect(screen.queryByRole('tabpanel')).toBeNull()
  localStorage.setItem('bad', '{')
  expect(readDock('bad')).toEqual(emptyDock())
  localStorage.setItem('bad', JSON.stringify({ tabs: ['papers', 'unsafe', 'papers'], active: 'unsafe' }))
  expect(readDock('bad')).toEqual({ tabs: ['papers'], active: 'papers' })
})

it('collapses old left/right/bottom layouts into one tab group without losing open tools', () => {
  localStorage.setItem('old', JSON.stringify({ groups: { left: ['profile'], right: ['papers', 'profile'], bottom: ['matrix'] }, active: { right: 'papers' }, sizes: { left: 55 } }))
  expect(readDock('old')).toEqual({ tabs: ['profile', 'papers', 'matrix'], active: 'papers' })
})

it('supports keyboard tab selection without moving or reordering tabs', async () => {
  dock()
  await userEvent.click(screen.getByRole('tab', { name: 'Open Understand' }))
  await userEvent.click(screen.getByRole('tab', { name: 'Open Papers' }))
  screen.getByRole('tab', { name: 'Open Papers' }).focus()
  await userEvent.keyboard('{ArrowLeft}')
  expect(screen.getByRole('tab', { name: 'Open Understand' })).toHaveFocus()
  expect(screen.getByRole('tab', { name: 'Open Understand' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Understand', 'Papers', 'Compare', 'Gaps', 'Directions', 'Activity'])
})

it('does not reopen a closed default Understand tab when the project is reloaded', async () => {
  const props = { projectId: 'clarify', requested: '', defaultUnderstand: true, onNavigate: vi.fn(), renderTool: (tab: string) => <Tool name={tab} /> }
  const view = render(<WorkspaceDock {...props}>Chat</WorkspaceDock>)
  await userEvent.click(screen.getByRole('button', { name: 'Close Understand' }))
  view.unmount()
  render(<WorkspaceDock {...props}>Chat</WorkspaceDock>)
  expect(screen.queryByRole('tabpanel')).toBeNull()
})

it('has no dots, dragging, placement overlays or resize controls and only one hide button', async () => {
  dock()
  await userEvent.click(screen.getByRole('tab', { name: 'Open Understand' }))
  expect(screen.getAllByRole('button', { name: 'Hide tools' })).toHaveLength(1)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByRole('separator')).toBeNull()
  expect(screen.queryByRole('button', { name: /Position|Dock|Shrink|Grow/ })).toBeNull()
  expect(document.querySelector('[draggable], .dock-drop-targets, .dock-launcher span[aria-hidden]')).toBeNull()
})

it('keeps tools and progress in one toolbar with no repeated tab strip in the content pane', async () => {
  render(<WorkspaceDock projectId="unified" requested="" defaultUnderstand={false} onNavigate={vi.fn()} toolbar={<button>Progress</button>} renderTool={(tab) => <Tool name={tab} />}>Chat</WorkspaceDock>)
  await userEvent.click(screen.getByRole('tab', { name: 'Open Understand' }))
  const toolbar = screen.getByRole('navigation', { name: 'Project views' }).closest('.workspace-toolbar')
  expect(toolbar).toContainElement(screen.getByRole('button', { name: 'Progress' }))
  expect(screen.getAllByRole('tablist')).toHaveLength(1)
  expect(screen.getAllByRole('tab')).toHaveLength(6)
  expect(document.querySelector('.dock-tabbar')).toBeNull()
  expect(toolbar).toContainElement(screen.getByRole('button', { name: 'Close Understand' }))
})
