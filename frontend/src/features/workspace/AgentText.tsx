import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import 'katex/dist/katex.min.css'

/** Model output is untrusted: render Markdown, never raw HTML or remote images. */
export const AgentText = memo(function AgentText({ text, options }: { text: string; options?: string[] }) {
  const extraOptions = [...new Set(options)].filter((option) => option && !text.includes(option))
  return (
    <div className="agent-markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 1000, maxSize: 20, errorColor: '#fca5a5' }], [rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        urlTransform={(url, key) => key === 'href' && /^(https?:|mailto:|#)/i.test(url) ? url : ''}
        components={{
          a: ({ href, children }) => href ? <a href={href} target={href.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
          img: ({ alt }) => <span className="text-ink-soft">{alt ? `[Image: ${alt}]` : '[Image omitted]'}</span>,
          pre: ({ children }) => <pre tabIndex={0} aria-label="Code block">{children}</pre>,
          table: ({ children }) => <div role="region" aria-label="Scrollable table" tabIndex={0} className="agent-table"><table>{children}</table></div>,
        }}>{text}</Markdown>
      {extraOptions.length > 0 && <ul>{extraOptions.map((option) => <li key={option}>{option}</li>)}</ul>}
    </div>
  )
})
import { memo } from 'react'
