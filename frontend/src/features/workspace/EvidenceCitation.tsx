import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { apiBlob } from '@/api/http'
import type { EvidenceReference } from '@/types'
import './evidence-citation.css'

const archivedPdf = /^\/projects\/[0-9a-f-]+\/evidence\/[0-9a-f-]+\/pdf$/i
const pdfPage = /^PDF p\. ([1-9]\d*)$/

export function evidenceSourceUrl(value: string | null | undefined, location?: string | null) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
    const page = location?.match(pdfPage)?.[1]
    if (page && /\.pdf$/i.test(url.pathname)) url.hash = `page=${page}`
    return url.href
  } catch {
    return undefined
  }
}

export function EvidenceSourceLink({ source, sectionUrl, location, className }: {
  source?: string | null; sectionUrl?: string | null; location?: string | null; className?: string
}) {
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const url = evidenceSourceUrl(source, location)
  const section = evidenceSourceUrl(sectionUrl)
  if (section) return <span className="inline-flex flex-wrap gap-x-3">
    <a href={section} target="_blank" rel="noopener noreferrer" className={className}>Open HTML excerpt</a>
    {url && <a href={url} target="_blank" rel="noopener noreferrer" className={className}>Open arXiv PDF</a>}
  </span>
  if (url) return <a href={url} target="_blank" rel="noopener noreferrer" className={className}>Open source</a>
  if (!source || !archivedPdf.test(source)) return null
  const path = source

  async function openPdf() {
    setError('')
    const tab = window.open('', '_blank')
    if (!tab) {
      setError('Allow pop-ups to open the analyzed PDF.')
      return
    }
    tab.opener = null
    setOpening(true)
    try {
      const file = await apiBlob(path)
      if (tab.closed) return
      const objectUrl = URL.createObjectURL(file)
      const page = location?.match(pdfPage)?.[1]
      tab.location.replace(page ? `${objectUrl}#page=${page}` : objectUrl)
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
    } catch {
      tab.close()
      setError('The analyzed PDF could not be opened.')
    } finally {
      setOpening(false)
    }
  }

  return <span>
    <button type="button" className={className} disabled={opening} onClick={() => void openPdf()}>
      {opening ? 'Opening PDF…' : 'Open analyzed PDF'}
    </button>
    {error && <span role="alert">{error}</span>}
  </span>
}

function positionPreview(trigger: HTMLButtonElement, panel: HTMLElement) {
  const anchor = trigger.getBoundingClientRect()
  const viewport = document.documentElement
  const edge = 8
  const gap = 4
  const top = Math.max(edge, anchor.top - gap)
  const bottom = Math.min(viewport.clientHeight - edge, anchor.bottom + gap)
  const below = viewport.clientHeight - Math.max(edge, bottom) - edge
  const above = Math.min(viewport.clientHeight - edge, top) - edge
  panel.style.maxHeight = ''
  const openAbove = panel.offsetHeight > below && above > below
  panel.style.maxHeight = `${Math.max(0, openAbove ? above : below)}px`
  panel.style.top = `${Math.max(edge, openAbove ? top - panel.offsetHeight : bottom)}px`
  panel.style.left = `${Math.max(edge, Math.min(anchor.left, viewport.clientWidth - panel.offsetWidth - edge))}px`
}

export function EvidenceCitation({ reference, showTitle = false, children }: {
  reference: EvidenceReference; showTitle?: boolean; children?: ReactNode
}) {
  const [mode, setMode] = useState<'preview' | 'pinned' | null>(null)
  const container = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const closeTimer = useRef<number>(undefined)
  const id = useId()
  const open = mode !== null
  const hasSource = Boolean(evidenceSourceUrl(reference.url, reference.location)
    || evidenceSourceUrl(reference.sectionUrl) || reference.url && archivedPdf.test(reference.url))
  const label = showTitle ? reference.title : `[${reference.label}]`
  const Wrapper = showTitle ? 'div' : 'span'

  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  useLayoutEffect(() => {
    const button = trigger.current
    const card = panel.current
    if (!open || !button || !card) return
    card.showPopover?.()
    const position = (event?: Event) => {
      if (event?.target === card) return
      positionPreview(button, card)
    }
    position()
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    return () => {
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      card.hidePopover?.()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setMode(null)
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (panel.current?.contains(document.activeElement)) trigger.current?.focus()
      setMode(null)
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [open])

  function preview() {
    window.clearTimeout(closeTimer.current)
    setMode((current) => current ?? 'preview')
  }

  function leavePreview() {
    window.clearTimeout(closeTimer.current)
    // Allow the pointer to cross the gap between the citation and the source card.
    closeTimer.current = window.setTimeout(() => {
      if (container.current?.contains(document.activeElement)) return
      setMode((current) => current === 'preview' ? null : current)
    }, 180)
  }

  return (
    <Wrapper ref={(node) => { container.current = node }} className={showTitle ? 'min-w-0' : undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMode(null)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'touch') leavePreview()
      }}>
      <button ref={trigger} type="button" className={showTitle
        ? 'evidence-citation-source min-h-11 rounded text-left text-sm leading-snug font-semibold break-words text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand'
        : 'evidence-citation'} aria-expanded={open}
        aria-controls={open ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch' && !document.querySelector('[data-evidence-pinned]')) preview()
        }}
        onFocus={preview}
        onClick={() => setMode((current) => current === 'pinned' ? null : 'pinned')}>
        {label}
      </button>
      {open && (
        <Wrapper ref={(node) => { panel.current = node }} id={id} popover="manual" role="region" aria-label={`Evidence ${label}`}
          data-evidence-pinned={mode === 'pinned' ? '' : undefined}
          tabIndex={hasSource ? undefined : 0}
          className="evidence-citation-card" onPointerEnter={() => window.clearTimeout(closeTimer.current)}>
          <strong className="evidence-citation-title">{reference.title}</strong>
          {hasSource ? <EvidenceSourceLink source={reference.url} sectionUrl={reference.sectionUrl} location={reference.location}
            className={showTitle ? 'text-brand underline underline-offset-2' : undefined} /> : <span>No link to the source yet.</span>}
          {children ?? <>
            {reference.location && <span>Location: {reference.location}</span>}
            {reference.claim?.trim() && (
              <span className="evidence-citation-section">
                <strong>AI assessment</strong>
                <span>{reference.claim}</span>
              </span>
            )}
            <span className="evidence-citation-section">
              <strong>Exact quote</strong>
              <span>{reference.quote?.trim() ? <q>{reference.quote}</q> : 'No exact quote saved yet.'}</span>
            </span>
            {reference.protocolQuote?.trim() && (
              <span className="evidence-citation-section">
                <strong>Evaluation protocol quote</strong>
                <span><q>{reference.protocolQuote}</q></span>
              </span>
            )}
          </>}
        </Wrapper>
      )}
    </Wrapper>
  )
}
