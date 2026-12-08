import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft, CircleHelp, ExternalLink, Maximize, Minus, Network, Plus, X } from 'lucide-react'
import { describeError, getCitationNeighborhood, type CitationNeighborhood, type CitationPaper } from '@/api/client'

export type CitationRoot = Omit<CitationPaper, 'publicationPeriod'>
type FocusPaper = Omit<CitationRoot, 'id'> & { openalexId?: string; publicationPeriod?: string | null }
type TrailPaper = FocusPaper & { neighborhood?: CitationNeighborhood }
type GraphState = { data?: CitationNeighborhood; error?: string }
type CitationEdge = { from: string; to: string }
type PlottedCitationEdge = CitationEdge & { age: number }
type CitationDirection = 'both' | 'citations' | 'references'
const action = 'inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-sm font-medium text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand'
const graphSelect = 'min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-brand'
const monthAndYear = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })

function publicationLabel(paper: FocusPaper) {
  const [year, month] = paper.publicationPeriod?.split('-').map(Number) ?? [paper.year, undefined]
  if (!year) return 'Publication date unknown'
  return month ? monthAndYear.format(Date.UTC(year, month - 1)) : `${year} (month unknown)`
}

function visibleNeighborhood(graph: CitationNeighborhood, direction: CitationDirection, limit: number, keepId?: string) {
  return {
    ...graph,
    citations: graph.citations.filter((paper, index) => paper.id === keepId || (direction !== 'references' && index < limit)),
    references: graph.references.filter((paper, index) => paper.id === keepId || (direction !== 'citations' && index < limit)),
  }
}

function visibleBranch(focus: FocusPaper, graph: CitationNeighborhood) {
  const id = graph.paperId
  const papers = new Map<string, CitationPaper>([[id, {
    ...focus, id, publicationPeriod: graph.publicationPeriod ?? focus.publicationPeriod ?? null,
  }]])
  const edges = new Map<string, CitationEdge>()
  for (const [direction, neighbors] of [['in', graph.citations], ['out', graph.references]] as const) {
    for (const paper of neighbors) {
      if (paper.id === id) continue
      papers.set(paper.id, paper)
      const edge = direction === 'in' ? { from: paper.id, to: id } : { from: id, to: paper.id }
      edges.set(`${edge.from}:${edge.to}`, edge)
    }
  }
  return { papers, edges }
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
  const [hopsShown, setHopsShown] = useState(2)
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
    hopsShown={hopsShown} setHopsShown={setHopsShown} paperLimit={paperLimit} setPaperLimit={setPaperLimit} />
}

function CitationDialog({ paper, load, onClose, hopsShown, setHopsShown, paperLimit, setPaperLimit }: {
  paper: CitationRoot; load: (openalexId?: string) => Promise<CitationNeighborhood>; onClose: () => void
  hopsShown: number; setHopsShown: (count: number) => void
  paperLimit: number; setPaperLimit: (limit: number) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const headingId = useId()
  const loadRef = useRef(load)
  const [rootId, setRootId] = useState<string>()
  const [trail, setTrail] = useState<TrailPaper[]>([paper])
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<GraphState>({})
  const [direction, setDirection] = useState<CitationDirection>('both')
  const focus = trail[trail.length - 1]!
  const hop = trail.length
  const firstShownHop = Math.max(1, hop - hopsShown + 1)
  const graph = state.data && visibleNeighborhood(state.data, direction, paperLimit)
  const branch = graph && visibleBranch(focus, graph)
  const selectedPapers = new Map(trail.map(({ openalexId }, index) => [openalexId ?? rootId ?? paper.id, hop - index - 1]))
  const sharedPapers = new Set<string>()
  const plottedPapers = new Map(branch?.papers)
  const paperAges = new Map([...plottedPapers.keys()].map((id) => [id, 0]))
  const plottedEdges = new Map<string, PlottedCitationEdge>()
  for (const [id, edge] of branch?.edges ?? []) plottedEdges.set(id, { ...edge, age: 0 })
  for (let index = hop - 2; index >= firstShownHop - 1; index--) {
    const previous = trail[index]!
    if (!previous.neighborhood) continue
    const nextId = trail[index + 1]?.openalexId
    const context = visibleBranch(previous, visibleNeighborhood(previous.neighborhood, direction, paperLimit, nextId))
    const age = hop - index - 1
    for (const [id, paper] of context.papers) {
      if (plottedPapers.has(id)) {
        if (!selectedPapers.has(id)) sharedPapers.add(id)
      } else {
        plottedPapers.set(id, paper)
        paperAges.set(id, age)
      }
    }
    for (const [id, edge] of context.edges) {
      if (!plottedEdges.has(id)) plottedEdges.set(id, { ...edge, age })
    }
  }

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  useEffect(() => {
    let current = true
    setState({})
    void loadRef.current(focus.openalexId).then((data) => {
      if (current) {
        if (!focus.openalexId) setRootId(data.paperId)
        setState({ data })
      }
    }, (error: unknown) => {
      if (current) setState({ error: describeError(error) })
    })
    return () => { current = false }
  }, [focus, attempt])

  function navigate(next: TrailPaper[]) {
    setState({})
    setTrail(next)
    heading.current?.focus()
    dialog.current?.scrollTo({ top: 0 })
  }

  const canExplore = (node: CitationPaper) => node.id !== graph?.paperId && !selectedPapers.has(node.id)

  function expand(node: CitationPaper) {
    if (state.data && canExplore(node)) {
      navigate([...trail.slice(0, -1), { ...focus, neighborhood: state.data }, { ...node, openalexId: node.id }])
    }
  }

  return <dialog ref={dialog} aria-labelledby={headingId} onClose={onClose}
    className="fixed inset-0 m-auto max-h-[90dvh] w-[min(58rem,calc(100%-1rem))] max-w-none overflow-y-auto rounded-xl border border-line bg-surface p-3 text-ink shadow-pop backdrop:bg-black/45 sm:p-5">
    <div className="flex items-center gap-x-2">
      <h2 id={headingId} ref={heading} tabIndex={-1} className="font-sans text-base font-semibold tracking-normal">Citation graph</h2>
      <p className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand" aria-live="polite">
        <span>Hop {hop}</span>
        {firstShownHop < hop && <span className="hidden sm:inline"> · {firstShownHop}–{hop} shown</span>}
      </p>
      <button type="button" className={`${action} ml-auto`} aria-label="Close citation graph" onClick={() => dialog.current?.close()}>
        <X aria-hidden size={19} />
      </button>
    </div>
    <p className="break-words text-sm font-medium">
      {focus.title}
      {state.data && <span className="ml-2 inline-block text-xs font-normal text-ink-soft">· {publicationLabel({
        ...focus, publicationPeriod: state.data.publicationPeriod ?? focus.publicationPeriod,
      })}</span>}
    </p>
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <label className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
        Hops
        <select aria-label="Hops shown" value={hopsShown} onChange={(event) => setHopsShown(Number(event.target.value))} className={graphSelect}>
          <option value={1}>Current only</option>
          <option value={2}>Last 2</option>
          <option value={3}>Last 3</option>
          <option value={4}>Last 4</option>
          <option value={5}>Last 5</option>
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
        Papers
        <select aria-label="Papers per direction" value={paperLimit} onChange={(event) => setPaperLimit(Number(event.target.value))} className={graphSelect}>
          <option value={5}>Top 5</option>
          <option value={10}>Top 10</option>
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
        Direction
        <select aria-label="Citation direction" value={direction} onChange={(event) => setDirection(event.target.value as CitationDirection)} className={graphSelect}>
          <option value="both">Both</option>
          <option value="references">References</option>
          <option value="citations">Cited by</option>
        </select>
      </label>
      {hop > 1 && <nav aria-label="Citation graph navigation" className="ml-auto flex">
        <button type="button" className={action} onClick={() => navigate(trail.slice(0, -1))}><ArrowLeft aria-hidden size={14} />Back</button>
        {hop > 2 && <button type="button" className={action} aria-label="Back to original paper"
          onClick={() => navigate(trail.slice(0, 1))}>Original</button>}
      </nav>}
    </div>
    {!state.data && !state.error && <p role="status" className="mt-4 text-sm text-ink-soft">Loading citations from OpenAlex…</p>}
    {state.error && <div className="mt-4">
      <p role="alert" className="text-sm text-bad">{state.error}</p>
      <button type="button" className={action} onClick={() => { setState({}); setAttempt(attempt + 1) }}>Try again</button>
    </div>}
    {graph && branch && plottedEdges.size > 0 && <div className="mt-2">
      <CitationNetwork key={`${graph.paperId}:${direction}:${hopsShown}`} papers={[...plottedPapers.values()]} edges={[...plottedEdges.values()].reverse()}
        focusedId={graph.paperId} paperAges={paperAges} selectedPapers={selectedPapers} sharedPapers={sharedPapers}
        expand={expand} canExplore={canExplore} />
    </div>}
    {graph && <div className="mt-3">
      <p className="mb-1 text-xs text-ink-soft">Connections for the selected paper</p>
      <div className={direction === 'both' ? 'grid gap-3 sm:grid-cols-2' : undefined}>
        {direction !== 'references' && <CitationList heading="Cited by" papers={graph.citations} expand={expand} canExplore={canExplore} />}
        {direction !== 'citations' && <CitationList heading="References" papers={graph.references} expand={expand} canExplore={canExplore} />}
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

const plot = { left: 36, right: 724, top: 24 }
const plotCenterX = (plot.left + plot.right) / 2
const unknownDatePosition = plot.right - 43
const fit = { x: 0, y: 0, scale: 1 }
const minZoom = 0.75
const maxZoom = 4
const verticalPadding = 40
const rankGap = 5
const panKeys: Record<string, [number, number]> = {
  ArrowLeft: [-28, 0], ArrowRight: [28, 0], ArrowUp: [0, -28], ArrowDown: [0, 28],
}
const viewButton = 'grid size-9 place-items-center rounded-md text-ink-soft hover:bg-brand-soft hover:text-brand disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-brand'

function monthPosition(paper: FocusPaper): number | null {
  const [year, month] = paper.publicationPeriod?.split('-').map(Number) ?? [paper.year, undefined]
  // A year-only record is placed midway through its year, without assigning it a month.
  return year ? year * 12 + (month ? month - 1 : 5.5) : null
}

function hitRadius(radius: number) {
  return Math.max(14, radius + 5)
}

function layoutCitationPlot(papers: CitationPaper[]) {
  const dates = papers.map(monthPosition).filter((value) => value != null)
  const firstMonth = dates.length ? Math.min(...dates) : 0
  const span = dates.length ? Math.max(...dates) - firstMonth : 0
  const unknownDate = dates.length < papers.length
  const dateStart = plot.left + 24
  const dateEnd = plot.right - (unknownDate ? 120 : 24)
  const countLog = (count: number) => Math.log10(count + 1)
  const mostCitedLog = countLog(Math.max(...papers.map(({ citationCount }) => citationCount ?? 0))) || 1
  const dateX = (month: number) => span
    ? dateStart + (month - firstMonth) / span * (dateEnd - dateStart)
    : (dateStart + dateEnd) / 2
  const ranked = [...papers].sort((a, b) => (b.citationCount ?? -1) - (a.citationCount ?? -1))
  const positions = new Map<string, { x: number; y: number; radius: number }>()
  let previousCount = Infinity
  let previousY = -rankGap
  for (const paper of ranked) {
    const month = monthPosition(paper)
    const x = month == null ? unknownDatePosition : dateX(month)
    const count = paper.citationCount ?? -1
    const share = countLog(Math.max(count, 0)) / mostCitedLog
    const radius = count < 0 ? 4 : 5 + 9 * share
    const rankedY = previousY + (count < previousCount ? rankGap : 0)
    let y = Math.max(130 * (1 - share), rankedY)
    // Leave room for hit targets at minimum zoom without moving papers off their time coordinates.
    for (const point of positions.values()) {
      const dx = (point.x - x) * minZoom
      const clearance = hitRadius(point.radius) + hitRadius(radius) + 2
      if (Math.abs(dx) < clearance) {
        y = Math.max(y, point.y + Math.sqrt(clearance ** 2 - dx ** 2))
      }
    }
    positions.set(paper.id, { x, y, radius })
    previousCount = count
    previousY = y
  }
  const topY = positions.get(ranked[0]!.id)!.y
  const height = Math.max(250, previousY - topY + 2 * verticalPadding)
  const offset = plot.top + (height - topY - previousY) / 2
  for (const point of positions.values()) {
    point.y += offset
  }
  return { positions, dateX, dates, firstMonth, span, unknownDate, bottom: plot.top + height }
}

function CitationNetwork({ papers, edges, focusedId, paperAges, selectedPapers, sharedPapers, expand, canExplore }: {
  papers: CitationPaper[]; edges: PlottedCitationEdge[]; focusedId: string; expand: (paper: CitationPaper) => void
  paperAges: ReadonlyMap<string, number>; selectedPapers: ReadonlyMap<string, number>; sharedPapers: ReadonlySet<string>
  canExplore: (paper: CitationPaper) => boolean
}) {
  const marker = useId()
  const clip = useId()
  const help = useId()
  const [view, setView] = useState(fit)
  const drag = useRef<{ id: number; x: number; y: number; ratio: number; start: typeof fit } | null>(null)
  const { positions, dateX, dates, firstMonth, span, unknownDate, bottom } = useMemo(
    () => layoutCitationPlot(papers), [papers],
  )
  const tickStep = Math.max(1, Math.ceil(span / (6 * view.scale)))
  const firstTick = Math.ceil(firstMonth)
  const dateTicks = dates.length && span
    ? Array.from({ length: 1 + Math.floor((firstMonth + span - firstTick) / tickStep) }, (_, i) => firstTick + i * tickStep)
    : dates.slice(0, 1)
  const projectX = (x: number) => x * view.scale + view.x
  const projectY = (y: number) => y + view.y
  const onXAxis = (x: number) => x >= plot.left && x <= plot.right
  const visibleDates = dateTicks.map((month) => ({ month, x: projectX(dateX(month)) })).filter(({ x }) => onXAxis(x))
  const unknownDateX = projectX(unknownDatePosition)
  const zoom = (factor: number) => setView(({ x, y, scale }) => {
    const next = Math.min(maxZoom, Math.max(minZoom, scale * factor))
    const ratio = next / scale
    return { scale: next, x: plotCenterX + (x - plotCenterX) * ratio, y }
  })

  return <div className="overflow-hidden rounded-lg border border-line bg-canvas">
    <div className="relative flex flex-wrap items-center gap-x-2 border-b border-line px-1 sm:px-2">
      <div role="group" aria-label="Graph view controls" className="flex items-center">
        <button type="button" aria-label="Zoom out" title="Zoom out" disabled={view.scale <= minZoom}
          className={viewButton} onClick={() => zoom(0.8)}><Minus aria-hidden size={16} /></button>
        <span className="min-w-8 text-center text-xs tabular-nums text-ink-soft">{Math.round(view.scale * 100)}%</span>
        <button type="button" aria-label="Zoom in" title="Zoom in" disabled={view.scale >= maxZoom}
          className={viewButton} onClick={() => zoom(1.25)}><Plus aria-hidden size={16} /></button>
        <button type="button" aria-label="Fit to view" title="Fit to view"
          disabled={view.x === 0 && view.y === 0 && view.scale === 1}
          className={viewButton} onClick={() => setView(fit)}><Maximize aria-hidden size={16} /></button>
      </div>
      <ul aria-label="Node colors" className="ml-auto flex flex-wrap gap-x-2 gap-y-1 py-1 text-xs text-ink-soft">
        <li className="flex items-center gap-1"><span aria-hidden className="size-2 rounded-full bg-brand" /> Path</li>
        {sharedPapers.size > 0 && <li className="flex items-center gap-1">
          <span aria-hidden className="size-2 rounded-full border border-src-paper bg-src-paper-bg" /> Shared
        </li>}
        <li className="flex items-center gap-1"><span aria-hidden className="size-2 rounded-full border border-ink-faint bg-surface" /> Other</li>
      </ul>
      <details>
        <summary aria-label="Map guide" title="Map guide" className={`${viewButton} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
          <CircleHelp aria-hidden size={16} />
        </summary>
        <div className="absolute right-1 z-10 w-64 max-w-[calc(100%-0.5rem)] space-y-1.5 rounded-lg border border-line bg-surface p-3 text-xs text-ink-soft shadow-pop">
          <p>Larger, higher dots have more citations. Arrows point to the cited paper.</p>
          <p>Older hops fade. Shared papers appear in multiple visible hops. Links on the selected path stay visible within those hops.</p>
          <p>Drag to pan, or focus the plot and use the arrow keys.</p>
          <p>Source: OpenAlex</p>
        </div>
      </details>
    </div>
    <p id={help} className="sr-only">Drag the plot or use arrow keys when it is focused.</p>
    <div role="group" aria-label="Citation plot view" aria-describedby={help} tabIndex={0}
      className="focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
      onKeyDown={(event) => {
        const offset = panKeys[event.key]
        if (!offset) return
        event.preventDefault()
        setView((current) => ({ ...current, x: current.x + offset[0], y: current.y + offset[1] }))
      }}>
      <svg aria-hidden="true" viewBox={`0 0 760 ${bottom + 52}`} data-citation-plot="timeline"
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
            <rect x={plot.left} y={plot.top} width={plot.right - plot.left} height={bottom - plot.top} rx="4" />
          </clipPath>
        </defs>
        <rect x={plot.left} y={plot.top} width={plot.right - plot.left} height={bottom - plot.top}
          rx="4" className="fill-surface stroke-line" />
        <g className="fill-ink-soft text-[13px]">
          {visibleDates.map(({ month, x }) => <g key={month}>
            <line x1={x} x2={x} y1={plot.top} y2={bottom} className="stroke-line" />
            <text x={x} y={bottom + 17} textAnchor="middle">{Number.isInteger(month)
              ? monthAndYear.format(Date.UTC(Math.floor(month / 12), month % 12))
              : Math.floor(month / 12)}</text>
          </g>)}
          {unknownDate && onXAxis(unknownDateX) &&
            <text x={unknownDateX} y={bottom + 17} textAnchor="middle">Unknown date</text>}
          <text x={plotCenterX} y={bottom + 40} textAnchor="middle" className="fill-ink font-semibold">Publication month and year</text>
        </g>
        <g clipPath={`url(#${clip})`}>
          <g data-citation-viewport>
            <g fill="none" className="stroke-ink-soft">
              {edges.map(({ from, to, age }) => {
                const a = positions.get(from)!
                const b = positions.get(to)!
                const ax = projectX(a.x)
                const ay = projectY(a.y)
                const bx = projectX(b.x)
                const by = projectY(b.y)
                const dx = bx - ax
                const dy = by - ay
                const length = Math.hypot(dx, dy)
                const start = a.radius + (from === focusedId ? 5 : 2)
                const end = b.radius + (to === focusedId ? 7 : 4)
                const move = `M ${ax + dx / length * start} ${ay + dy / length * start}`
                const target = `${bx - dx / length * end} ${by - dy / length * end}`
                // Arcs keep links between papers on the same row from reading as one citation chain.
                const bend = Math.min(105, 14 + Math.sqrt(length) * 3)
                const d = dy === 0
                  ? `${move} Q ${(ax + bx) / 2} ${ay + (ay >= (plot.top + bottom) / 2 ? -bend : bend)} ${target}`
                  : `${move} L ${target}`
                return <path key={`${from}:${to}`} data-citation-edge={`${from}:${to}`} d={d} markerEnd={`url(#${marker})`}
                  opacity={0.65 * 0.65 ** age} />
              })}
            </g>
            {papers.map((paper) => {
              const { x, y, radius } = positions.get(paper.id)!
              const cx = projectX(x)
              const cy = projectY(y)
              const labelOnRight = cx < plotCenterX
              const active = paper.id === focusedId
              const age = paperAges.get(paper.id)!
              const selectedAge = selectedPapers.get(paper.id)
              const selected = selectedAge !== undefined
              const shared = sharedPapers.has(paper.id)
              const explorable = age === 0 && !active && canExplore(paper)
              const label = paper.title.length > 27 ? `${paper.title.slice(0, 26)}…` : paper.title
              const dotStyle = selected ? 'fill-brand' : shared ? 'fill-src-paper-bg stroke-src-paper stroke-2'
                : 'fill-surface stroke-ink-faint stroke-2 group-hover:fill-brand-soft'
              return <g key={paper.id} data-paper-node={paper.id} onClick={explorable ? () => expand(paper) : undefined}
                opacity={Math.max(0.18, 0.65 ** (selectedAge ?? age))} className={explorable ? 'group cursor-pointer' : 'group'}>
                <title>{paper.title} · {publicationLabel(paper)} · {paper.citationCount?.toLocaleString() ?? 'Unknown'} citations{selected ? ' · Selected path' : shared ? ' · Shared between visible hops' : ''}</title>
                <circle cx={cx} cy={cy} r={hitRadius(radius)} fill="transparent" />
                {active && <circle cx={cx} cy={cy} r={radius + 4} className="fill-brand-soft stroke-brand" />}
                <circle cx={cx} cy={cy} r={radius} className={dotStyle} />
                <text x={cx + (labelOnRight ? 12 : -12)} y={cy - radius - 5} textAnchor={labelOnRight ? 'start' : 'end'} paintOrder="stroke"
                  className={`pointer-events-none fill-ink stroke-surface stroke-4 text-[13px] ${active ? 'font-semibold' : 'opacity-0 group-hover:opacity-100'}`}>{label}</text>
              </g>
            })}
          </g>
        </g>
      </svg>
    </div>
  </div>
}
