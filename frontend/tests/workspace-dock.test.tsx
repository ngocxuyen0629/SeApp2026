// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceDock } from '../src/features/workspace/WorkspaceDock'

beforeEach(() => localStorage.clear())
function Tool({ name }: { name: string }) {
  const [text, setText] = useState('')
  return <input aria-label={`${name} filter`} value={text} onChange={(e) => setText(e.target.value)} />
}
const dock = (requested = '', onNavigate = vi.fn()) => render(
  <WorkspaceDock requested={requested} onNavigate={onNavigate} toolbar={<button>Progress</button>} renderTool={(tab) => <Tool name={tab} />}>
    <textarea aria-label="Chat draft" />
  </WorkspaceDock>,
)
const pick = (name: string) => userEvent.click(screen.getByRole('button', { name: name === 'Chat' ? 'Chat' : `Open ${name}` }))
const nav = () => screen.getByRole('navigation', { name: 'Project views' })

it('starts on Chat and shows one view at a time', async () => {
  dock()
  expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByLabelText('Chat draft')).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Papers' })).toBeNull()

  await pick('Papers')
  expect(screen.getByLabelText('papers filter')).toBeVisible()
  expect(screen.getByLabelText('Chat draft')).not.toBeVisible()
  expect(screen.getByRole('button', { name: 'Open Papers' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'false')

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
})

it('keeps the chat draft and each tool filter while switching views', async () => {
  dock()
  await userEvent.type(screen.getByLabelText('Chat draft'), 'Draft')
  await pick('Papers')
  await userEvent.type(screen.getByLabelText('papers filter'), 'RCT')
  await pick('Understand')
  await pick('Papers')
  expect(screen.getByLabelText('papers filter')).toHaveValue('RCT')
  await pick('Chat')
  expect(screen.getByLabelText('Chat draft')).toBeVisible()
  expect(screen.getByLabelText('Chat draft')).toHaveValue('Draft')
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
  await pick('Chat')
  expect(onNavigate.mock.calls).toEqual([['directions'], ['chat']])
})

it('opens the requested view from the address and follows later address changes', () => {
  const props = { onNavigate: vi.fn(), renderTool: (tab: string) => <Tool name={tab} /> }
  const view = render(<WorkspaceDock requested="gaps" {...props}>Chat</WorkspaceDock>)
  expect(screen.getByLabelText('gaps filter')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Open Gaps' })).toHaveAttribute('aria-pressed', 'true')
  view.rerender(<WorkspaceDock requested="matrix" {...props}>Chat</WorkspaceDock>)
  expect(screen.getByLabelText('matrix filter')).toBeVisible()
  view.rerender(<WorkspaceDock requested="" {...props}>Chat</WorkspaceDock>)
  expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
})

it('ignores an unknown address value', () => {
  dock('unsafe')
  expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
})

it('keeps the progress control in the same toolbar as the views', () => {
  dock()
  expect(nav().closest('.workspace-toolbar')).toContainElement(screen.getByRole('button', { name: 'Progress' }))
})
