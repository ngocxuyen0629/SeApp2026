// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { BenchmarkEvidencePanel } from '../src/features/workspace/BenchmarkEvidencePanel'

const result = { paper_title: 'Evaluation', source_url: 'uploaded-pdf', page: 4, model: 'Baseline',
  metric: 'Accuracy', split: 'test', protocol: '8-shot', score: '80.00', unit: '%', direction: 'higher',
  quote: 'Baseline reached 80 percent.', protocol_quote: 'The test uses eight examples.' }

it('uses the table’s verified comparison groups and preserves score direction and source pages', async () => {
  const open = vi.fn()
  render(<BenchmarkEvidencePanel evidence={{ benchmark: 'GSM8K', status: 'found', results: [
    result, { ...result, model: 'Improved', score: '88.2', page: 7 },
    { ...result, model: 'Validation model', split: 'validation' },
    { ...result, model: 'Zero-shot model', protocol: '0-shot' },
    { ...result, model: 'Fraction model', unit: 'number', score: '0.8' },
    { ...result, model: 'Error 2', metric: 'Error', direction: 'lower', score: '2' },
    { ...result, model: 'Error -1', metric: 'Error', direction: 'lower', score: '-1' },
  ], visual_observations: [{ ...result, model: 'Unverified', score: '99' }] }} onOpenPdf={open} />)
  const tables = screen.getAllByRole('table')
  const charts = screen.getAllByRole('list', { name: 'Score chart' })
  expect(charts).toHaveLength(5)
  expect(tables).toHaveLength(charts.length)
  charts.forEach((chart, index) => {
    const names = within(chart).getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    expect(names).toEqual(within(tables[index]).getAllByRole('button').map((button) => button.getAttribute('aria-label')))
  })
  const first = within(charts[0])
  expect(first.getAllByRole('listitem').map((row) => row.textContent)).toEqual([expect.stringContaining('Improved88.2%'), expect.stringContaining('Baseline80.00%')])
  expect(within(charts[4]).getAllByRole('listitem')[0]).toHaveTextContent('Error -1')
  expect(screen.getByText('Unverified')).toBeVisible()
  const improved = first.getByRole('button', { name: 'Open source for Improved, page 7' })
  improved.focus()
  await userEvent.keyboard('{Enter}')
  await userEvent.click(within(tables[0]).getByRole('button', { name: 'Open source for Improved, page 7' }))
  expect(open.mock.calls).toEqual([[7], [7]])
})
