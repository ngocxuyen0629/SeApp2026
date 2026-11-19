// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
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
async function openTool(name: string) {
  await userEvent.click(screen.getByRole('button', { name: `Open ${name}` }))
}

it('preserves filters and chat drafts through tab switching, hiding and closing', async () => {
  dock()
  await userEvent.type(screen.getByLabelText('Chat draft'), 'Draft')
  await openTool('Papers')
  await userEvent.type(screen.getByLabelText('papers filter'), 'RCT')
  await openTool('Understand')
  expect(screen.getAllByRole('tablist')).toHaveLength(1)
  await userEvent.click(screen.getByRole('tab', { name: 'Papers' }))
  expect(screen.getByLabelText('papers filter')).toHaveValue('RCT')
  await userEvent.click(screen.getByRole('button', { name: 'Hide tools', exact: true }))
  expect(screen.queryByRole('tabpanel')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Show tools' }))
  await userEvent.click(screen.getByRole('button', { name: 'Close Papers' }))
  await openTool('Papers')
  expect(screen.getByLabelText('papers filter')).toHaveValue('RCT')
  expect(screen.getByLabelText('Chat draft')).toHaveValue('Draft')
})

it('restores project-specific tabs and rejects corrupt or unknown saved values', async () => {
  const view = dock()
  await openTool('Papers')
  view.unmount()
  const restored = dock()
  expect(screen.getByRole('tab', { name: 'Papers' })).toHaveAttribute('aria-selected', 'true')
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
  await openTool('Understand')
  await openTool('Papers')
  screen.getByRole('tab', { name: 'Papers' }).focus()
  await userEvent.keyboard('{ArrowLeft}')
  expect(screen.getByRole('tab', { name: 'Understand' })).toHaveFocus()
  expect(screen.getByRole('tab', { name: 'Understand' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Understand', 'Papers'])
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
  await openTool('Understand')
  expect(screen.getAllByRole('button', { name: 'Hide tools' })).toHaveLength(1)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByRole('separator')).toBeNull()
  expect(screen.queryByRole('button', { name: /Position|Dock|Shrink|Grow/ })).toBeNull()
  expect(document.querySelector('[draggable], .dock-drop-targets, .dock-launcher span[aria-hidden]')).toBeNull()
})

it('keeps direct tool buttons and progress above, with open tabs in the right pane and no Open tool menu', async () => {
  render(<WorkspaceDock projectId="unified" requested="" defaultUnderstand={false} onNavigate={vi.fn()} toolbar={<button>Progress</button>} renderTool={(tab) => <Tool name={tab} />}>Chat</WorkspaceDock>)
  await openTool('Understand')
  await openTool('Papers')
  const toolbar = screen.getByRole('navigation', { name: 'Project views' }).closest('.workspace-toolbar')
  expect(toolbar).toContainElement(screen.getByRole('button', { name: 'Progress' }))
  expect(screen.getAllByRole('tablist')).toHaveLength(1)
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  expect(toolbar).not.toContainElement(screen.getByRole('tablist'))
  expect(within(screen.getByRole('navigation', { name: 'Project views' })).queryByRole('tab')).toBeNull()
  expect(document.querySelector('.dock-tabbar')).toContainElement(screen.getByRole('button', { name: 'Close Understand' }))
  expect(within(screen.getByRole('navigation', { name: 'Project views' })).getByRole('button', { name: 'Open Compare' })).toBeVisible()
  expect(screen.queryByLabelText('Open tool')).toBeNull()
  expect(screen.queryByText('Open tool')).toBeNull()
})

it('closes a background tab without hiding the selected tab and focuses its neighbour when closing the selected tab', async () => {
  dock()
  await openTool('Understand'); await openTool('Papers'); await openTool('Compare')
  await userEvent.click(screen.getByRole('button', { name: 'Close Understand' }))
  expect(screen.getByRole('tab', { name: 'Compare' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByLabelText('matrix filter')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Close Compare' }))
  expect(screen.getByRole('tab', { name: 'Papers' })).toHaveFocus()
  expect(screen.getByLabelText('papers filter')).toBeVisible()
})

it('selects an already open tool directly without creating another tab or losing its state', async () => {
  dock()
  await openTool('Papers')
  await userEvent.type(screen.getByLabelText('papers filter'), 'RCT')
  await openTool('Understand')
  await openTool('Papers')
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Papers', 'Understand'])
  expect(screen.getByRole('button', { name: 'Open Papers' })).toHaveAttribute('data-open', 'true')
  expect(screen.getByRole('button', { name: 'Open Papers' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Open Understand' })).toHaveAttribute('data-open', 'true')
  expect(screen.getByRole('button', { name: 'Open Understand' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('button', { name: 'Open Compare' })).toHaveAttribute('data-open', 'false')
  expect(screen.getByLabelText('papers filter')).toHaveValue('RCT')
})

it.each(['Understand', 'Papers', 'Compare', 'Gaps', 'Directions', 'Activity'])(
  'closes %s when its toolbar button is pressed again while selected', async (name) => {
    const view = dock()
    await openTool(name)
    expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
    await openTool(name)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.getByRole('button', { name: `Open ${name}` })).toHaveAttribute('data-open', 'false')
    view.unmount()
    dock()
    expect(screen.queryByRole('tablist')).toBeNull()
  },
)

it('reveals a hidden tool before closing it from the toolbar and selects its neighbour on close', async () => {
  dock()
  await openTool('Understand')
  await openTool('Papers')
  await userEvent.click(screen.getByRole('button', { name: 'Hide tools' }))
  await openTool('Papers')
  expect(screen.getByRole('tab', { name: 'Papers' })).toHaveAttribute('aria-selected', 'true')
  await openTool('Papers')
  expect(screen.queryByRole('tab', { name: 'Papers' })).toBeNull()
  expect(screen.getByRole('tab', { name: 'Understand' })).toHaveAttribute('aria-selected', 'true')
})
