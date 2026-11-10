import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import 'katex/dist/katex.min.css'
import { ChevronDown, CircleHelp } from 'lucide-react'

export function AgentExplanation({ text }: { text: string }) {
  return (
    <details className="group/explanation mt-2.5 rounded-lg bg-sunken text-sm text-ink-soft">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 marker:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
        <CircleHelp aria-hidden size={14} className="shrink-0 text-brand" />
        <span className="flex-1">Giải thích thêm</span>
        <ChevronDown aria-hidden size={14} className="shrink-0 transition-transform group-open/explanation:rotate-180" />
      </summary>
      <div className="px-3 pb-3"><AgentText text={text} /></div>
    </details>
  )
}

/** Only remove an exact copy of the numbered options while their full-text buttons are visible. */
export function withoutRepeatedOptions(text: string, options?: string[]): string {
  if (!options?.length) return text
  const list = options.map((option, index) => `${index + 1}. ${option}`).join('\n')
  return `\n${text}\n`.replace(`\n${list}\n`, '\n').trim()
}

/** Model output is untrusted: render Markdown, never raw HTML or remote images. */
export const AgentText = memo(function AgentText({ text }: { text: string }) {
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
    </div>
  )
})
import { memo } from 'react'
