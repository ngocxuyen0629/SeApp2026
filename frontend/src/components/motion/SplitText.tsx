import { useEffect, useRef, useState, type CSSProperties, type ElementType } from 'react'

interface Word { text: string; em: boolean }

/** "Read *papers* faster" → words, with the starred ones marked for emphasis. */
function parse(src: string): Word[] {
  let em = false
  return src.split(' ').filter(Boolean).map((raw) => {
    if (raw.startsWith('*')) em = true
    const word = { text: raw.replace(/\*/g, ''), em }
    if (raw.endsWith('*')) em = false
    return word
  })
}

/**
 * Headline whose words rise out of a mask, one after another, when it scrolls into view.
 * Screen readers get the plain sentence; the animated words are hidden from them.
 */
export function SplitText({ text, as: Tag = 'span', id, className, emClassName, delay = 0 }: {
  text: string; as?: ElementType; id?: string; className?: string; emClassName?: string; delay?: number
}) {
  const ref = useRef<HTMLElement>(null)
  const [shown, setShown] = useState(false)
  const words = parse(text)

  useEffect(() => {
    const el = ref.current
    if (!el || !('IntersectionObserver' in window)) { setShown(true); return }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); io.disconnect() } }, { threshold: 0.3 })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <Tag ref={ref} id={id} className={className} data-split-in={shown} style={{ '--base': `${delay}ms` } as CSSProperties}>
      <span className="sr-only">{words.map((w) => w.text).join(' ')}</span>
      <span aria-hidden>
        {words.map((w, i) => (
          <span key={i}>
            <span className="split-word" style={{ '--w': i } as CSSProperties}>
              <span className={w.em ? emClassName : undefined}>{w.text}</span>
            </span>{' '}
          </span>
        ))}
      </span>
    </Tag>
  )
}
