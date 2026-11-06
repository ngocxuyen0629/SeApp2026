// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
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
})
