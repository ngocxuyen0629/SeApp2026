// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { AgentText } from '../src/features/workspace/AgentText'

describe('AgentText', () => {
  it('renders paragraphs, emphasis, headings, lists and preserves soft line breaks', () => {
    const { container } = render(<AgentText text={'### Evaluation\n\nChoose **accuracy** or *retention*.\nA separate line.\n\n1. Compare answers\n2. Review evidence\n\n- Keep assumptions explicit\n\n> A limitation\n\n---'} />)
    expect(screen.getByRole('heading', { name: 'Evaluation' })).toBeInTheDocument()
    expect(container.querySelector('strong')).toHaveTextContent('accuracy')
    expect(container.querySelector('em')).toHaveTextContent('retention')
    expect(container.querySelector('p')?.textContent).toContain('\nA separate line.')
    expect(container.querySelectorAll('ol > li')).toHaveLength(2)
    expect(container.querySelectorAll('ul > li')).toHaveLength(1)
    expect(container.querySelector('blockquote')).toHaveTextContent('A limitation')
    expect(container.querySelector('hr')).toBeInTheDocument()
  })

  it('renders GFM tables in a keyboard-scrollable container', () => {
    render(<AgentText text={'| Method | Score |\n| --- | --- |\n| RAG | 0.9 |'} />)
    const region = screen.getByRole('region', { name: 'Scrollable table' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('columnheader', { name: 'Method' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'RAG' })).toBeInTheDocument()
  })

  it('renders inline and display formulas with accessible MathML', () => {
    const { container } = render(<AgentText text={'Score $F_1 = \\frac{2PR}{P+R}$.\n\n$$\n\\sum_{i=1}^{n} x_i\n$$'} />)
    expect(container.querySelectorAll('.katex')).toHaveLength(2)
    expect(container.querySelector('.katex-display')).toBeInTheDocument()
    expect(container.querySelectorAll('math')).toHaveLength(2)
    expect(container.querySelector('annotation')).toHaveTextContent('F_1 = \\frac{2PR}{P+R}')
  })

  it('keeps malformed formulas readable instead of crashing', () => {
    const { container } = render(<AgentText text={'Before $\\notARealCommand{x}$ after.'} />)
    expect(container).toHaveTextContent('\\notARealCommand')
    expect(container).toHaveTextContent('Before')
    expect(container).toHaveTextContent('after.')
  })

  it('highlights fenced code but preserves plain code and unsupported languages', () => {
    const { container } = render(<AgentText text={'Use `top_k`.\n\n```python\nprint("hello")\n```\n\n```unknown-language\n<a>&keep this\n```'} />)
    expect(container.querySelector('p > code')).toHaveTextContent('top_k')
    expect(container.querySelector('.hljs-string')).toHaveTextContent('"hello"')
    expect(container.querySelector('code.language-unknown-language')).toHaveTextContent('<a>&keep this')
    expect(screen.getAllByLabelText('Code block')).toHaveLength(2)
    expect(screen.getAllByLabelText('Code block')[0]).toHaveAttribute('tabindex', '0')
  })

  it('blocks raw HTML, unsafe links, remote images and untrusted math commands', () => {
    const { container } = render(<AgentText text={'<script>alert(1)</script>\n\n<img src="https://example.com/tracker" onerror="alert(1)">\n\n[Bad](javascript:alert%281%29)\n\n![Tracking pixel](https://example.com/pixel.png)\n\n$\\href{javascript:alert(1)}{click}$'} />)
    expect(container.querySelector('script, img, iframe, style')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(screen.getByText('Bad')).toBeInTheDocument()
    expect(screen.getByText('[Image: Tracking pixel]')).toBeInTheDocument()
  })

  it('opens safe external links with opener protection', () => {
    render(<AgentText text={'[Source](https://example.com/paper) and [Section](#evaluation)'} />)
    expect(screen.getByRole('link', { name: 'Source' })).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('link', { name: 'Source' })).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByRole('link', { name: 'Section' })).not.toHaveAttribute('target')
  })

  const citedReport = 'Bằng chứng [E1].\n\n| Phương pháp | Nguồn |\n| --- | --- |\n| RAG | [E1] |\n\n[E1]: #report-evidence-E1'
  const references = [{ label: 'E1', title: 'Article title', claim: 'AI interpretation', quote: 'Exact abstract excerpt', url: 'https://doi.org/10.1/example' }]

  it('links a saved PDF citation to the authenticated viewer at the quoted page', async () => {
    const path = '/projects/aa11/evidence/bb22/pdf'
    render(<AgentText text={citedReport} evidenceReferences={[{ ...references[0], url: path, location: 'PDF p. 8' }]} />)
    await userEvent.click(screen.getAllByRole('button', { name: '[E1]' })[0])
    const link = screen.getByRole('link', { name: 'Open analyzed PDF' })
    expect(link).toHaveAttribute('href', `${path}#page=8`)
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('previews the same saved source in prose and a Markdown table', async () => {
    render(<AgentText text={citedReport} evidenceReferences={references} />)
    const [prose, table] = screen.getAllByRole('button', { name: '[E1]' })
    expect(table.closest('td')).toBeInTheDocument()
    expect(prose).toHaveAttribute('aria-expanded', 'false')

    fireEvent.pointerEnter(prose, { pointerType: 'mouse' })
    expect(prose).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Article title')).toBeVisible()
    expect(screen.getByText('AI assessment')).toBeVisible()
    expect(screen.getByText('AI interpretation')).toBeVisible()
    expect(screen.getByText('Exact quote')).toBeVisible()
    expect(screen.getByText('Exact abstract excerpt')).toBeVisible()
    fireEvent.pointerLeave(prose, { pointerType: 'mouse' })
    await waitFor(() => expect(prose).toHaveAttribute('aria-expanded', 'false'))

    fireEvent.pointerEnter(table, { pointerType: 'mouse' })
    expect(screen.getByText('Article title')).toBeVisible()
  })

  it('keeps the hover preview open while the pointer moves onto the source link', async () => {
    const user = userEvent.setup()
    render(<AgentText text={'[E1]\n\n[E1]: #report-evidence-E1'} evidenceReferences={references} />)
    const citation = screen.getByRole('button', { name: '[E1]' })
    await user.hover(citation)
    const source = screen.getByRole('link', { name: 'Open source' })
    await user.unhover(citation)
    await user.hover(source)
    expect(citation).toHaveAttribute('aria-expanded', 'true')
    expect(source).toBeVisible()
    await user.unhover(source)
    await waitFor(() => expect(citation).toHaveAttribute('aria-expanded', 'false'))
  })

  it('leaves a pinned citation open when another citation is hovered', async () => {
    const user = userEvent.setup()
    render(<AgentText text={citedReport} evidenceReferences={references} />)
    const [first, second] = screen.getAllByRole('button', { name: '[E1]' })
    await user.click(first)
    await user.hover(second)
    expect(first).toHaveAttribute('aria-expanded', 'true')
    expect(second).toHaveAttribute('aria-expanded', 'false')
    await user.click(second)
    expect(first).toHaveAttribute('aria-expanded', 'false')
    expect(second).toHaveAttribute('aria-expanded', 'true')
  })

  it('opens on keyboard focus, tabs into the source, and restores focus after Escape', async () => {
    const user = userEvent.setup()
    render(<AgentText text={'[E1]\n\n[E1]: #report-evidence-E1'} evidenceReferences={references} />)
    const citation = screen.getByRole('button', { name: '[E1]' })

    await user.tab()
    expect(citation).toHaveFocus()
    expect(citation).toHaveAttribute('aria-expanded', 'true')
    await user.tab()
    const source = screen.getByRole('link', { name: 'Open source' })
    expect(source).toHaveFocus()
    expect(source).toHaveAttribute('href', 'https://doi.org/10.1/example')
    expect(source).toHaveAttribute('rel', 'noopener noreferrer')
    await user.keyboard('{Escape}')
    expect(citation).toHaveFocus()
    expect(citation).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens and pins on tap, dismisses outside, and identifies missing quote or source', async () => {
    const user = userEvent.setup()
    render(<AgentText text={'[E1]\n\nNội dung báo cáo\n\n[E1]: #report-evidence-E1'} evidenceReferences={[{ label: 'E1', title: 'Article without abstract', url: 'javascript:alert(1)' }]} />)
    const citation = screen.getByRole('button', { name: '[E1]' })

    await user.pointer([{ keys: '[TouchA>]', target: citation }, { keys: '[/TouchA]' }])
    expect(citation).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('No exact quote saved yet.')).toBeVisible()
    expect(screen.getByText('No link to the source yet.')).toBeVisible()
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.pointerLeave(citation, { pointerType: 'mouse' })
    await user.click(screen.getByText('Nội dung báo cáo'))
    expect(citation).toHaveAttribute('aria-expanded', 'false')
  })

  it('preserves archived links while rendering an unresolved reserved citation as text', () => {
    render(<AgentText text={'[E1] và [E2], [Mục](#evaluation).\n\n[E1]: https://doi.org/10.1/old\n[E2]: #report-evidence-E2'} />)
    expect(screen.getByRole('link', { name: 'E1' })).toHaveAttribute('href', 'https://doi.org/10.1/old')
    expect(screen.getByRole('link', { name: 'Mục' })).toHaveAttribute('href', '#evaluation')
    expect(screen.getByText('[E2]')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '[E2]' })).toBeNull()
  })
})
