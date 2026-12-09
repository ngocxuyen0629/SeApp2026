// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { getPaperGraph } from '../src/api/client'
import { PaperCitationGraph } from '../src/features/workspace/PaperCitationGraph'
import { layoutCitationTimeline } from '../src/features/workspace/paperCitationTimeline'

vi.mock('../src/api/client', () => ({
  describeError: String,
  getPaperGraph: vi.fn(),
}))

it('places known publication days within the same month at different timeline coordinates', () => {
  const paper = { title: 'Paper', year: 2022, publicationPeriod: '2022-09', citationCount: 10 }
  const { nodes, ticks, right, bottom } = layoutCitationTimeline([
    { ...paper, id: 'early', publicationDate: '2022-09-02' },
    { ...paper, id: 'late', publicationDate: '2022-09-28' },
    { ...paper, id: 'month' },
    { ...paper, id: 'unknown', year: null, publicationPeriod: null },
  ], { width: 320, height: 400 })
  const positions = new Map(nodes.map((node) => [node.id, node.x]))
  expect(positions.get('early')).toBeLessThan(positions.get('month')!)
  expect(positions.get('month')).toBeLessThan(positions.get('late')!)
  expect(positions.get('late')).toBeLessThan(positions.get('unknown')!)
  expect(ticks.at(-1)?.label).toBe('Unknown date')
  expect(right).toBe(308)
  expect(bottom).toBe(368)
  expect(nodes.every(({ y }) => y > 12 && y < bottom)).toBe(true)
})

it('shows the same papers in both modes and draws only indexed citations as timeline arrows', async () => {
  const seed = { id: 'W1', title: 'Seed paper', year: 2022, publicationPeriod: '2022', citationCount: 10 }
  const other = { id: 'W2', title: 'Related paper', year: 2021, publicationPeriod: '2021', citationCount: 20 }
  const unrelatedByCitation = { ...other, id: 'W3', title: 'Indirect paper' }
  const fetchGraph = vi.mocked(getPaperGraph).mockResolvedValueOnce({
    seedId: seed.id, similarityAvailable: true, graph: {
      papers: [seed, other, unrelatedByCitation],
      edges: [{ source: seed.id, target: unrelatedByCitation.id, score: .6, sharedReferences: 2, sharedCitations: 1 }],
      citationEdges: [{ source: seed.id, target: other.id }, { source: other.id, target: unrelatedByCitation.id }],
    },
  })
  const prototype = HTMLDialogElement.prototype
  const modal = Object.getOwnPropertyDescriptor(prototype, 'showModal')
  Object.defineProperty(prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
  try {
    render(<PaperCitationGraph projectId="project" paper={{ ...seed, id: 'project-paper' }} onClose={() => {}} />)
    const map = await screen.findByLabelText('Paper similarity map')
    expect(map.querySelectorAll('line')).toHaveLength(1)
    const nodeColor = (title: string) => within(map).getByRole('button', { name: title }).querySelector('circle:nth-of-type(2)')
    expect(nodeColor(other.title)?.getAttribute('stroke')).toBe('#865014')
    expect(nodeColor(unrelatedByCitation.title)?.getAttribute('stroke')).toBe('#0f5132')
    expect(nodeColor(other.title)?.getAttribute('fill')).not.toBe(nodeColor(unrelatedByCitation.title)?.getAttribute('fill'))
    const radii = [...map.querySelectorAll('g[role=button] circle:nth-of-type(2)')].map((circle) => circle.getAttribute('r'))
    const fills = [...map.querySelectorAll('g[role=button] circle:nth-of-type(2)')].map((circle) => circle.getAttribute('fill'))
    expect(fetchGraph).toHaveBeenCalledWith('project', { ...seed, id: 'project-paper' })
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: unrelatedByCitation.title }))
    expect(screen.getByText('Score: 0.600 / 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Citations' }))
    const timeline = screen.getByLabelText('Paper citation map')
    expect(within(timeline).getAllByRole('button')).toHaveLength(3)
    const relatedNode = within(timeline).getByRole('button', { name: other.title })
    const atFit = relatedNode.getAttribute('transform')
    const zoomIn = screen.getByRole('button', { name: 'Zoom in' })
    fireEvent.click(zoomIn)
    const zoomed = relatedNode.getAttribute('transform')
    expect(zoomed).not.toBe(atFit)
    fireEvent.keyDown(timeline, { key: 'ArrowRight' })
    expect(relatedNode.getAttribute('transform')).not.toBe(zoomed)
    for (let step = 0; step < 6; step++) fireEvent.click(zoomIn)
    expect(zoomIn).not.toBeDisabled()
    fireEvent.click(zoomIn)
    expect(zoomIn).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    expect(relatedNode.getAttribute('transform')).toBe(atFit)
    expect([...timeline.querySelectorAll('g[role=button] circle:nth-of-type(2)')].map((circle) => circle.getAttribute('r'))).toEqual(radii)
    expect([...timeline.querySelectorAll('g[role=button] circle:nth-of-type(2)')].map((circle) => circle.getAttribute('fill'))).toEqual(fills)
    const arrow = (edge: string) => timeline.querySelector(`[data-citation-edge="${edge}"] [marker-end]`)
    expect(timeline.querySelectorAll('[marker-end]')).toHaveLength(2)
    expect(arrow('W1:W2')?.classList.contains('opacity-10')).toBe(false)
    expect(arrow('W2:W3')?.classList.contains('opacity-10')).toBe(true)
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Cites: Related paper' }))
    expect(screen.getByRole('heading', { name: 'Citation direction' })).toBeTruthy()
    fireEvent.click(within(timeline).getByRole('button', { name: unrelatedByCitation.title }))
    expect(timeline.querySelectorAll('[marker-end]')).toHaveLength(2)
    expect(arrow('W1:W2')?.classList.contains('opacity-10')).toBe(true)
    expect(arrow('W2:W3')?.classList.contains('opacity-10')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Similarity' }))
    expect(screen.getByLabelText('Paper similarity map')).toBeTruthy()
    const details = within(screen.getByRole('complementary', { name: 'Paper details' }))
    expect(details.getByRole('heading', { name: unrelatedByCitation.title })).toBeTruthy()
    expect(details.queryByRole('combobox')).toBeNull()
    fireEvent.keyDown(within(screen.getByLabelText('Paper similarity map')).getByRole('button', { name: other.title }), { key: 'Enter' })
    expect(details.getByRole('heading', { name: other.title })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Citations' }))
    expect(details.getByRole('heading', { name: other.title })).toBeTruthy()
    expect(details.queryByRole('combobox')).toBeNull()
    expect(fetchGraph).toHaveBeenCalledTimes(1)
  } finally {
    if (modal) Object.defineProperty(prototype, 'showModal', modal)
    else Reflect.deleteProperty(prototype, 'showModal')
  }
})
