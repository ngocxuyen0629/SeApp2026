import { useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from 'react'
import clsx from 'clsx'

type Preview = { character: string; index: number }

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const previewDuration = 1200

function characters(value: string): string[] {
  return Array.from(segmenter.segment(value.normalize('NFC')), item => item.segment)
}

function changedCharacter(previous: string, value: string): Preview | null {
  const before = characters(previous)
  const after = characters(value)
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++

  let beforeEnd = before.length
  let afterEnd = after.length
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--
    afterEnd--
  }

  if (afterEnd - start !== 1) return null
  return { character: after[start], index: start }
}

type Props = InputHTMLAttributes<HTMLInputElement> & { value: string; withReveal?: boolean }

export function PasswordInput({ value, withReveal, onChange, onBlur, onScroll, onSelect, className, style, ...props }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  const mask = useRef<HTMLDivElement>(null)
  const glyph = useRef<HTMLSpanElement>(null)
  const maskLength = props.type === 'password' ? characters(value).length : 0
  const visible = maskLength ? preview : null

  useEffect(() => () => clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    if (mask.current && input.current) mask.current.scrollLeft = input.current.scrollLeft
  }, [value, maskLength])
  useLayoutEffect(() => {
    if (!visible || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const fade = glyph.current?.animate?.([
      { opacity: 1 },
      { opacity: 1, offset: 0.7 },
      { opacity: 0 },
    ], { duration: previewDuration, fill: 'forwards' })
    return () => fade?.cancel()
  }, [visible])

  const clearPreview = () => {
    clearTimeout(timer.current)
    setPreview(null)
  }

  return (
    <div className="relative">
      <input {...props} ref={input} value={value} className={clsx(className, 'font-mono', withReveal && 'pr-11')}
        style={maskLength ? { ...style, color: 'transparent', caretColor: 'var(--color-ink)' } : style}
        onChange={event => {
          clearTimeout(timer.current)
          const next = props.type === 'password' ? changedCharacter(value, event.target.value) : null
          setPreview(next)
          if (next) timer.current = setTimeout(() => setPreview(null), previewDuration)
          onChange?.(event)
        }}
        onBlur={event => {
          clearPreview()
          onBlur?.(event)
        }}
        onSelect={event => {
          const field = event.currentTarget
          if (field.selectionStart !== field.selectionEnd) clearPreview()
          onSelect?.(event)
        }}
        onScroll={event => {
          if (mask.current) mask.current.scrollLeft = event.currentTarget.scrollLeft
          onScroll?.(event)
        }} />
      {maskLength > 0 && (
        <div ref={mask} aria-hidden="true" className={clsx('pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 overflow-hidden whitespace-pre font-mono text-sm text-ink',
          withReveal ? 'right-11' : 'right-3')}>
          {Array.from({ length: maskLength }, (_, index) => {
            const showing = visible?.index === index
            return (
              <span key={index} className={clsx('relative inline-block w-[1ch] text-center', showing && "before:content-['•']")}>
                {showing
                  ? <span ref={glyph} className="absolute inset-0 bg-surface">{visible.character}</span>
                  : '•'}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
