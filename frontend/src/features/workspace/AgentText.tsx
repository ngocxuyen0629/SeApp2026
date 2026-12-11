import { memo, useMemo } from 'react'
import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import 'katex/dist/katex.min.css'
import type { EvidenceReference } from '@/types'
import { EvidenceCitation } from './EvidenceCitation'

function splitOnce(value: string, separator: string): [string, string] | null {
  const index = value.indexOf(separator)
  return index < 0 ? null : [value.slice(0, index), value.slice(index + separator.length)]
}

function isOptionRendered(text: string, option: string): boolean {
  if (text.includes(option)) return true
  const parts = option
    .split(/\s*(?:\n|•)\s*/)
    .map((part) => part.replace(/^(?:•|-)\s*/, '').trim())
    .filter(Boolean)
  if (!parts.length) return true
  const [intro, ...details] = parts
  const split = splitOnce(intro, ' — ') ?? splitOnce(intro, ': ')
  const segments = [...(split ?? [intro]), ...details].map((segment) => segment.trim()).filter(Boolean)
  return segments.length > 1 && segments.every((segment) => text.includes(segment))
}

/** Model output is untrusted: render Markdown, never raw HTML or remote images. */
export const AgentText = memo(function AgentText({ text, options, evidenceReferences }: {
  text: string; options?: string[]; evidenceReferences?: EvidenceReference[]
}) {
  const extraOptions = [...new Set(options?.map((option) => option.trim()).filter(Boolean))]
    .filter((option) => !isOptionRendered(text, option))
  const components = useMemo<Components>(() => {
    const references = new Map(evidenceReferences?.map((reference) => [reference.label, reference]))
    return {
      a: ({ href, children }) => {
        const label = href?.match(/^#report-evidence-([ES][1-9]\d*)$/)?.[1]
        if (label) {
          const reference = references.get(label)
          return reference ? <EvidenceCitation reference={reference} /> : <span>[{label}]</span>
        }
        return href ? <a href={href} target={href.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer">{children}</a> : <span>{children}</span>
      },
      img: ({ alt }) => <span className="text-ink-soft">{alt ? `[Image: ${alt}]` : '[Image omitted]'}</span>,
      pre: ({ children }) => <pre tabIndex={0} aria-label="Code block">{children}</pre>,
      table: ({ children }) => <div role="region" aria-label="Scrollable table" tabIndex={0} className="agent-table"><table>{children}</table></div>,
    }
  }, [evidenceReferences])
  return (
    <div className="agent-markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 1000, maxSize: 20, errorColor: '#fca5a5' }], [rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        urlTransform={(url, key) => key === 'href' && /^(https?:|mailto:|#)/i.test(url) ? url : ''}
        components={components}>{text}</Markdown>
      {extraOptions.length > 0 && <ul>{extraOptions.map((option) => <li key={option}>{option}</li>)}</ul>}
    </div>
  )
})
