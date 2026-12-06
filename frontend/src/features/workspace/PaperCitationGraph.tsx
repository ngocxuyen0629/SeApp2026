import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ExternalLink, Maximize, Minus, Network, Plus, X } from 'lucide-react'
import { describeError, getCitationNeighborhood, type CitationNeighborhood, type CitationPaper } from '@/api/client'

export type CitationRoot = Omit<CitationPaper, 'publicationPeriod'>
type FocusPaper = Omit<CitationRoot, 'id'> & { openalexId?: string; publicationPeriod?: string | null }
type GraphState = { data?: CitationNeighborhood; error?: string }
type CitationEdge = { from: string; to: string }
const action = 'inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-sm font-medium text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand'
const monthAndYear = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })

function publicationLabel(paper: FocusPaper) {
  const [year, month] = paper.publicationPeriod?.split('-').map(Number) ?? [paper.year, undefined]
  if (!year) return 'Publication date unknown'
  return month ? monthAndYear.format(Date.UTC(year, month - 1)) : `${year} (month unknown)`
}

function visibleNetwork(root: CitationPaper, neighborhoods: Map<string, CitationNeighborhood>, limit: number, maxDepth: number) {
  const papers = new Map([[root.id, root]])
  const paths = new Map<string, string[]>([[root.id, []]])
  const edges = new Map<string, CitationEdge>()
  const pending = [root.id]
  let depth = 0
  for (const id of pending) {
    const path = paths.get(id)!
    const links = neighborhoods.get(id)
    if (!links || path.length >= maxDepth) continue
    for (const [direction, neighbors] of [['in', links.citations], ['out', links.references]] as const) {
      for (const paper of neighbors.slice(0, limit)) {
        if (paper.id === id) continue
        if (!papers.has(paper.id)) {
          papers.set(paper.id, paper)
          paths.set(paper.id, [...path, paper.id])
          pending.push(paper.id)
          depth = Math.max(depth, path.length + 1)
        }
        const edge = direction === 'in' ? { from: paper.id, to: id } : { from: id, to: paper.id }
        edges.set(`${edge.from}:${edge.to}`, edge)
      }
    }
  }
  return { papers, paths, edges: [...edges.values()], depth }
}

export function CitationGraphButton({ paper, onOpen }: { paper: CitationRoot; onOpen: (paper: CitationRoot) => void }) {
  return <button type="button" aria-label={`Citation graph for ${paper.title}`} onClick={() => onOpen(paper)}
    className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs font-medium text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand">
    <Network aria-hidden size={13} />Citation graph
  </button>
}

/** Keep successful reads and in-flight requests for the lifetime of this project's Papers panel. */
export function PaperCitationGraph({ projectId, paper, onClose }: {
  projectId: string; paper: CitationRoot | null; onClose: () => void
}) {
  const cache = useRef(new Map<string, Promise<CitationNeighborhood>>())
  const [maxDepth, setMaxDepth] = useState(2)
  const [paperLimit, setPaperLimit] = useState(5)
  if (!paper) return null

  const load = (openalexId?: string) => {
    const key = openalexId ?? paper.id
    const saved = cache.current.get(key)
    if (saved) return saved
    const request = getCitationNeighborhood(projectId, paper.id, openalexId).then((data) => {
      cache.current.set(data.paperId, Promise.resolve(data))
      return data
    }).catch((error) => {
      cache.current.delete(key)
      throw error
    })
    cache.current.set(key, request)
    return request
  }

  return <CitationDialog key={paper.id} paper={paper} load={load} onClose={onClose}
    maxDepth={maxDepth} setMaxDepth={setMaxDepth} paperLimit={paperLimit} setPaperLimit={setPaperLimit} />
}

function CitationDialog({ paper, load, onClose, maxDepth, setMaxDepth, paperLimit, setPaperLimit }: {
  paper: CitationRoot; load: (openalexId?: string) => Promise<CitationNeighborhood>; onClose: () => void
  maxDepth: number; setMaxDepth: (depth: number) => void
  paperLimit: number; setPaperLimit: (limit: number) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const headingId = useId()
  const loadRef = useRef(load)
  const [rootId, setRootId] = useState<string>()
  const [trail, setTrail] = useState<FocusPaper[]>([paper])
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<GraphState>({})
  const [neighborhoods, setNeighborhoods] = useState(() => new Map<string, CitationNeighborhood>())
  const focus = trail[trail.length - 1]!
  const original = rootId ? neighborhoods.get(rootId) : undefined
  const root = original && { ...paper, id: original.paperId, publicationPeriod: original.publicationPeriod }
  const network = root ? visibleNetwork(root, neighborhoods, paperLimit, maxDepth) : undefined
  const focusedId = focus.openalexId ?? root?.id
  const graph = state.data && {
    ...state.data, citations: state.data.citations.slice(0, paperLimit), references: state.data.references.slice(0, paperLimit),
  }

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  useEffect(() => {
    let current = true
    setState({})
    void loadRef.current(focus.openalexId).then((data) => {
      setNeighborhoods((previous) => previous.has(data.paperId) ? previous : new Map(previous).set(data.paperId, data))
      if (current) {
        if (!focus.openalexId) setRootId(data.paperId)
        setState({ data })
      }
    }, (error: unknown) => {
      if (current) setState({ error: describeError(error) })
    })
    return () => { current = false }
  }, [focus, attempt])

  function navigate(next: FocusPaper[]) {
    setState({})
    setTrail(next)
    heading.current?.focus()
    dialog.current?.scrollTo({ top: 0 })
  }

  const canExplore = (node: CitationPaper) => {
    const path = network?.paths.get(node.id)
    return node.id !== focusedId && path !== undefined && path.length < maxDepth
  }

  function expand(node: CitationPaper) {
    if (!network || !canExplore(node)) return
    navigate([trail[0]!, ...network.paths.get(node.id)!.map((id) => ({ ...network.papers.get(id)!, openalexId: id }))])
  }

  function adjustGraph(limit: number, depth: number) {
    if (!root || !focus.openalexId) return
    const next = visibleNetwork(root, neighborhoods, limit, depth)
    const remaining = [...trail].reverse().find(({ openalexId }) => {
      const path = next.paths.get(openalexId ?? root.id)
      return path !== undefined && path.length < depth
    })
    const path = next.paths.get(remaining?.openalexId ?? root.id)!
    if (path.length !== trail.length - 1 || path.some((id, index) => id !== trail[index + 1]?.openalexId)) {
      navigate([trail[0]!, ...path.map((id) => ({ ...next.papers.get(id)!, openalexId: id }))])
    }
  }

  return <dialog ref={dialog} aria-labelledby={headingId} onClose={onClose}
    className="fixed inset-0 m-auto max-h-[90dvh] w-[min(58rem,calc(100%-1rem))] max-w-none overflow-y-auto rounded-xl border border-line bg-surface p-4 text-ink shadow-pop backdrop:bg-black/45 sm:p-6">
    <div className="flex items-start justify-between gap-3">
      <h2 id={headingId} ref={heading} tabIndex={-1} className="font-sans text-lg font-semibold tracking-normal">Citation graph</h2>
      <button type="button" className={action} aria-label="Close citation graph" onClick={() => dialog.current?.close()}>
        <X aria-hidden size={19} />
      </button>
    </div>
    <p className="break-words text-sm font-medium">{focus.title}</p>
    {state.data && <p className="mt-0.5 text-xs text-ink-soft">{publicationLabel({
      ...focus, publicationPeriod: state.data.publicationPeriod ?? focus.publicationPeriod,
    })}</p>}
    <p className="mt-1 text-xs text-ink-soft">OpenAlex · Larger nodes have more citations. Arrows point to the cited paper.</p>
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <label className="flex items-center gap-2 text-xs font-medium text-ink-soft">
        Max citation depth
        <select value={maxDepth} onChange={(event) => {
          const depth = Number(event.target.value)
          setMaxDepth(depth)
          adjustGraph(paperLimit, depth)
        }} className="min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-brand">
          <option value={1}>1 hop (direct)</option>
          <option value={2}>2 hops</option>
          <option value={3}>3 hops</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-xs font-medium text-ink-soft">
        Papers per direction
        <select value={paperLimit} onChange={(event) => {
          const limit = Number(event.target.value)
          setPaperLimit(limit)
          adjustGraph(limit, maxDepth)
        }}
          className="min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-brand">
          <option value={5}>Top 5</option>
          <option value={10}>Top 10</option>
        </select>
      </label>
      <p className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft" aria-live="polite">
        <span className="rounded-full bg-brand-soft px-2 py-0.5 font-medium text-brand">Hop {network?.depth || 1} of {maxDepth}</span>
        {(network?.depth ?? 1) < maxDepth
          ? `Click a paper to reveal hop ${(network?.depth || 1) + 1}.`
          : maxDepth === 1 ? 'Increase the depth limit to expand a branch.' : 'Click another paper to explore its branch.'}
      </p>
    </div>
    {trail.length > 1 && <nav aria-label="Citation graph navigation" className="mt-2 flex flex-wrap gap-2">
      <button type="button" className={action} onClick={() => navigate(trail.slice(0, -1))}><ArrowLeft aria-hidden size={15} />Back</button>
      {trail.length > 2 && <button type="button" className={action} onClick={() => navigate(trail.slice(0, 1))}>Back to original paper</button>}
    </nav>}
    {!state.data && !state.error && <p role="status" className="mt-4 text-sm text-ink-soft">Loading citations from OpenAlex…</p>}
    {state.error && <div className="mt-4">
      <p role="alert" className="text-sm text-bad">{state.error}</p>
      <button type="button" className={action} onClick={() => { setState({}); setAttempt(attempt + 1) }}>Try again</button>
    </div>}
    {root && network && network.edges.length > 0 && <div className="mt-4">
      <CitationNetwork papers={[...network.papers.values()]} edges={network.edges}
        rootId={root.id} focusedId={focusedId} expand={expand} canExplore={canExplore} />
    </div>}
    {graph && <div className="mt-3">
      <p className="mb-1 text-xs text-ink-soft">Connections for the selected paper</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <CitationList heading="Cited by" papers={graph.citations} expand={expand} canExplore={canExplore} />
        <CitationList heading="References" papers={graph.references} expand={expand} canExplore={canExplore} />
      </div>
    </div>}
  </dialog>
}

function CitationList({ heading, papers, expand, canExplore }: {
  heading: string; papers: CitationPaper[]; expand: (paper: CitationPaper) => void
  canExplore: (paper: CitationPaper) => boolean
}) {
  const headingId = useId()
  return <section aria-labelledby={headingId} className="min-w-0 rounded-lg border border-line p-3">
    <h3 id={headingId} className="font-sans text-sm font-semibold tracking-normal">{heading} · {papers.length}</h3>
    {papers.length === 0 && <p className="mt-2 text-xs text-ink-soft">No papers found in OpenAlex.</p>}
    <ol className="mt-1 divide-y divide-line">
      {papers.map((paper) => <li key={paper.id} className="flex items-start gap-2 py-1.5">
        <div className="min-w-0 flex-1">
          <button type="button" aria-label={`Explore ${paper.title}`} disabled={!canExplore(paper)} onClick={() => expand(paper)}
            className="rounded-sm text-left text-sm font-medium text-brand [overflow-wrap:anywhere] enabled:hover:underline focus-visible:outline-2 focus-visible:outline-brand disabled:text-ink">{paper.title}</button>
          <p className="text-xs text-ink-soft">{publicationLabel(paper)} · {paper.citationCount == null ? 'Citation count unknown' : `${paper.citationCount.toLocaleString()} citations`}</p>
        </div>
        <a href={`https://openalex.org/${paper.id}`} target="_blank" rel="noreferrer" aria-label={`Open ${paper.title} in OpenAlex`}
          className={action}><ExternalLink aria-hidden size={14} /></a>
      </li>)}
    </ol>
  </section>
}

const compact = new Intl.NumberFormat('en', { notation: 'compact' })
const plot = { left: 82, right: 724, top: 34, bottom: 284 }
const fit = { x: 0, y: 0, scale: 1 }
const minZoom = 0.75
const maxZoom = 4
const plotCenter = { x: (plot.left + plot.right) / 2, y: (plot.top + plot.bottom) / 2 }
const panKeys: Record<string, [number, number]> = {
  ArrowLeft: [-28, 0], ArrowRight: [28, 0], ArrowUp: [0, -28], ArrowDown: [0, 28],
}
const viewButton = 'grid size-9 place-items-center rounded-md text-ink-soft hover:bg-brand-soft hover:text-brand disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-brand'

function monthPosition(paper: FocusPaper): number | null {
  const [year, month] = paper.publicationPeriod?.split('-').map(Number) ?? [paper.year, undefined]
  // A year-only record is placed midway through its year, without assigning it a month.
  return year ? year * 12 + (month ? month - 1 : 5.5) : null
}

function layoutCitationPlot(papers: CitationPaper[]) {
  const dates = papers.map(monthPosition).filter((value) => value != null)
  const firstMonth = dates.length ? Math.min(...dates) : 0
  const span = dates.length ? Math.max(...dates) - firstMonth : 0
  const unknownDate = dates.length < papers.length
  const unknownCount = papers.some(({ citationCount }) => citationCount == null)
  const dateEnd = plot.right - (unknownDate ? 100 : 22)
  const dateWidth = dateEnd - plot.left - 20
  const countBase = plot.bottom - (unknownCount ? 46 : 14)
  const countLog = (count: number) => Math.log10(count + 1)
  const mostCitedLog = countLog(Math.max(...papers.map(({ citationCount }) => citationCount ?? 0)))
  const maxLog = Math.max(1, Math.ceil(mostCitedLog))
  const dateX = (month: number) => span
    ? plot.left + 20 + (month - firstMonth) / span * dateWidth
    : (plot.left + dateEnd) / 2
  const countY = (count: number) => countBase - countLog(count) / maxLog * (countBase - plot.top - 12)
  const countTicks = [0, ...Array.from({ length: maxLog }, (_, i) => 10 ** (i + 1))]
  const positions = new Map<string, { x: number; y: number; radius: number }>()
  for (const paper of papers) {
    const month = monthPosition(paper)
    const date = month == null ? plot.right - 43 : dateX(month)
    const y = paper.citationCount == null ? plot.bottom - 13 : countY(paper.citationCount)
    const radius = paper.citationCount == null ? 4 : 5 + 9 * countLog(paper.citationCount) / (mostCitedLog || 1)
    const spread = month == null || span === 0 ? 39 : Math.min(39, dateWidth / span * 0.2)
    // Offset crowded dots within their month, without moving a paper into another period.
    const x = [0, -1, 1, -2, 2, -3, 3].map((offset) => date + offset * spread / 3)
      .find((candidate) => candidate > plot.left + 9 && candidate < plot.right - 9 &&
        [...positions.values()].every((point) => Math.hypot(point.x - candidate, point.y - y) > point.radius + radius + 4)) ?? date
    positions.set(paper.id, { x, y, radius })
  }
  return { positions, dateX, countY, dates, firstMonth, span, countTicks, unknownDate, unknownCount }
}

function CitationNetwork({ papers, edges, rootId, focusedId, expand, canExplore }: {
  papers: CitationPaper[]; edges: CitationEdge[]; rootId: string; focusedId?: string; expand: (paper: CitationPaper) => void
  canExplore: (paper: CitationPaper) => boolean
}) {
  const marker = useId()
  const clip = useId()
  const help = useId()
  const [view, setView] = useState(fit)
  const drag = useRef<{ id: number; x: number; y: number; ratio: number; start: typeof fit } | null>(null)
  const { positions, dateX, countY, dates, firstMonth, span, countTicks, unknownDate, unknownCount } = useMemo(
    () => layoutCitationPlot(papers), [papers],
  )
  const tickStep = Math.max(1, Math.ceil(span / (6 * view.scale)))
  const firstTick = Math.ceil(firstMonth)
  const dateTicks = dates.length && span
    ? Array.from({ length: 1 + Math.floor((firstMonth + span - firstTick) / tickStep) }, (_, i) => firstTick + i * tickStep)
    : dates.slice(0, 1)
  const projectX = (x: number) => x * view.scale + view.x
  const projectY = (y: number) => y * view.scale + view.y
  const onXAxis = (x: number) => x >= plot.left && x <= plot.right
  const onYAxis = (y: number) => y >= plot.top && y <= plot.bottom
  const visibleDates = dateTicks.map((month) => ({ month, x: projectX(dateX(month)) })).filter(({ x }) => onXAxis(x))
  const visibleCounts = countTicks.map((count) => ({ count, y: projectY(countY(count)) })).filter(({ y }) => onYAxis(y))
  const unknownDateX = projectX(plot.right - 43)
  const unknownCountY = projectY(plot.bottom - 13)
  const zoom = (factor: number) => setView(({ x, y, scale }) => {
    const next = Math.min(maxZoom, Math.max(minZoom, scale * factor))
    const ratio = next / scale
    return { scale: next, x: plotCenter.x + (x - plotCenter.x) * ratio, y: plotCenter.y + (y - plotCenter.y) * ratio }
  })

  return <div className="overflow-hidden rounded-lg border border-line bg-canvas">
    <div role="group" aria-label="Graph view controls" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-2 py-1">
      <button type="button" aria-label="Zoom out" title="Zoom out" disabled={view.scale <= minZoom}
        className={viewButton} onClick={() => zoom(0.8)}><Minus aria-hidden size={16} /></button>
      <span className="min-w-10 text-center text-xs tabular-nums text-ink-soft">{Math.round(view.scale * 100)}%</span>
      <button type="button" aria-label="Zoom in" title="Zoom in" disabled={view.scale >= maxZoom}
        className={viewButton} onClick={() => zoom(1.25)}><Plus aria-hidden size={16} /></button>
      <button type="button" aria-label="Fit to view" title="Fit to view"
        disabled={view.x === 0 && view.y === 0 && view.scale === 1}
        className={viewButton} onClick={() => setView(fit)}><Maximize aria-hidden size={16} /></button>
      <p id={help} className="text-xs text-ink-soft">Drag the plot or use arrow keys when it is focused.</p>
    </div>
    <div role="group" aria-label="Citation plot view" aria-describedby={help} tabIndex={0}
      className="focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
      onKeyDown={(event) => {
        const offset = panKeys[event.key]
        if (!offset) return
        event.preventDefault()
        setView((current) => ({ ...current, x: current.x + offset[0], y: current.y + offset[1] }))
      }}>
      <svg aria-hidden="true" viewBox="0 0 760 336" data-citation-plot="date-citations"
        className="block w-full cursor-grab touch-none select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as Element).closest('[data-paper-node]')) return
          const ratio = event.currentTarget.getScreenCTM()?.a
          if (!ratio) return
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, ratio, start: view }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const origin = drag.current
          if (origin?.id !== event.pointerId) return
          setView({
            ...origin.start,
            x: origin.start.x + (event.clientX - origin.x) / origin.ratio,
            y: origin.start.y + (event.clientY - origin.y) / origin.ratio,
          })
        }}
        onLostPointerCapture={() => { drag.current = null }}>
        <defs>
          <marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
          </marker>
          <clipPath id={clip}>
            <rect x={plot.left} y={plot.top} width={plot.right - plot.left} height={plot.bottom - plot.top} rx="4" />
          </clipPath>
        </defs>
        <rect x={plot.left} y={plot.top} width={plot.right - plot.left} height={plot.bottom - plot.top}
          rx="4" className="fill-surface stroke-line" />
        <g className="fill-ink-soft text-[13px]">
          {visibleDates.map(({ month, x }) => <g key={month}>
            <line x1={x} x2={x} y1={plot.top} y2={plot.bottom} className="stroke-line" />
            <text x={x} y={plot.bottom + 17} textAnchor="middle">{Number.isInteger(month)
              ? monthAndYear.format(Date.UTC(Math.floor(month / 12), month % 12))
              : Math.floor(month / 12)}</text>
          </g>)}
          {visibleCounts.map(({ count, y }) => <g key={count}>
            <line x1={plot.left} x2={plot.right} y1={y} y2={y} className="stroke-line" />
            <text x={plot.left - 7} y={y + 4} textAnchor="end">{compact.format(count)}</text>
          </g>)}
          {unknownDate && onXAxis(unknownDateX) &&
            <text x={unknownDateX} y={plot.bottom + 17} textAnchor="middle">Unknown</text>}
          {unknownCount && onYAxis(unknownCountY) &&
            <text x={plot.left - 7} y={unknownCountY + 4} textAnchor="end">Unknown</text>}
          <text x={plotCenter.x} y={324} textAnchor="middle" className="fill-ink font-semibold">Publication month and year</text>
          <text transform="translate(20 159) rotate(-90)" textAnchor="middle" className="fill-ink font-semibold">Citations (log scale)</text>
        </g>
        <g clipPath={`url(#${clip})`}>
          <g data-citation-viewport transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            <g fill="none" className="stroke-ink-soft">
              {edges.map(({ from, to }) => {
                const a = positions.get(from)!
                const b = positions.get(to)!
                const dx = b.x - a.x
                const dy = b.y - a.y
                const length = Math.hypot(dx, dy)
                const start = a.radius + 2
                const end = b.radius + 4
                const d = length <= start + end ? `M ${a.x} ${a.y - start} Q ${a.x + 34} ${a.y - 37} ${b.x + end} ${b.y}`
                  : `M ${a.x + dx / length * start} ${a.y + dy / length * start} L ${b.x - dx / length * end} ${b.y - dy / length * end}`
                return <path key={`${from}:${to}`} data-citation-edge={`${from}:${to}`} d={d} markerEnd={`url(#${marker})`} />
              })}
            </g>
            {papers.map((paper) => {
              const { x, y, radius } = positions.get(paper.id)!
              const active = paper.id === focusedId
              const original = paper.id === rootId
              const explorable = !active && canExplore(paper)
              const label = paper.title.length > 27 ? `${paper.title.slice(0, 26)}…` : paper.title
              return <g key={paper.id} data-paper-node={paper.id} onClick={explorable ? () => expand(paper) : undefined}
                className={explorable ? 'group cursor-pointer' : 'group'}>
                <title>{paper.title} · {publicationLabel(paper)} · {paper.citationCount?.toLocaleString() ?? 'Unknown'} citations</title>
                <circle cx={x} cy={y} r={Math.max(14, radius + 3)} fill="transparent" />
                {active && <circle cx={x} cy={y} r={radius + 4} className="fill-brand-soft stroke-brand" />}
                <circle cx={x} cy={y} r={radius}
                  className={active || original ? 'fill-brand' : 'fill-surface stroke-brand stroke-2 group-hover:fill-brand'} />
                <text x={x + (x < 390 ? 12 : -12)} y={y - radius - 5} textAnchor={x < 390 ? 'start' : 'end'} paintOrder="stroke"
                  className={`pointer-events-none fill-ink stroke-surface stroke-4 text-[13px] ${active || original ? 'font-semibold' : 'opacity-0 group-hover:opacity-100'}`}>{label}</text>
              </g>
            })}
          </g>
        </g>
      </svg>
    </div>
  </div>
}
