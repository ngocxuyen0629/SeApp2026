import { useId, useMemo, useRef, useState } from 'react'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force'
import { ExternalLink, Minus, Plus } from 'lucide-react'
import type { CitationEdge, PaperGraphData, SimilarityEdge } from '@/api/client'
import { citationRadiusScale, layoutCitationTimeline, type PlotPaper } from './paperCitationTimeline'

type PlotEdge = { source: PlotPaper; target: PlotPaper; similarity?: SimilarityEdge }
const edgeKey = (link: PlotEdge) => `${link.source.id}:${link.target.id}`
const fit = { scale: 1, x: 0, y: 0 }
const colors = {
  seed: ['#3f5fd5', '#3f5fd5', 'Seed', 263],
  reference: ['#fce6bd', '#865014', 'Reference (seed → paper)', 74],
  citing: ['#f0dfff', '#7942a4', 'Cited by (paper → seed)', 305],
  mutual: ['#f9d6e4', '#93365e', 'Both directions', 350],
  indirect: ['#d1fae5', '#0f5132', 'Indirect connection', 155],
} as const

function layout({ papers, edges }: PaperGraphData) {
  const radius = citationRadiusScale(papers)
  const nodes: PlotPaper[] = papers.map((paper, index) => {
    const angle = index * Math.PI * (3 - Math.sqrt(5))
    const offset = 12 * Math.sqrt(index)
    return { ...paper, x: Math.cos(angle) * offset, y: Math.sin(angle) * offset,
      radius: radius(paper) }
  })
  const links = plotEdges(nodes, edges)
  forceSimulation(nodes)
    .force('link', forceLink<PlotPaper, PlotEdge>(links).distance(({ similarity }) => 130 - 46 * (similarity?.score ?? 0))
      .strength(({ similarity }) => .35 + .25 * (similarity?.score ?? 0)))
    .force('charge', forceManyBody().strength(-145))
    .force('collision', forceCollide<PlotPaper>((paper) => paper.radius + 6).iterations(3))
    .force('x', forceX(0).strength(.05))
    .force('y', forceY(0).strength(.05))
    .stop().tick(300)
  const left = Math.min(...nodes.map(({ x, radius }) => x - radius)) - 24
  const top = Math.min(...nodes.map(({ y, radius }) => y - radius)) - 24
  const right = Math.max(...nodes.map(({ x, radius }) => x + radius)) + 24
  const bottom = Math.max(...nodes.map(({ y, radius }) => y + radius)) + 24
  return { nodes, links, left, top, width: right - left, height: bottom - top }
}

function plotEdges(nodes: PlotPaper[], edges: (CitationEdge | SimilarityEdge)[]): PlotEdge[] {
  const byId = new Map(nodes.map((paper) => [paper.id, paper]))
  return edges.flatMap((edge) => {
    const source = byId.get(edge.source), target = byId.get(edge.target)
    return source && target ? [{ source, target, similarity: 'score' in edge ? edge : undefined }] : []
  })
}

function citationPoints(from: [number, number], to: [number, number], link: PlotEdge, bidirectional: boolean) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  const middle: [number, number] | null = Math.abs(dy) < 1 || bidirectional
    ? [(from[0] + to[0]) / 2 - Math.sign(dy) * 14, (from[1] + to[1]) / 2 + Math.sign(dx) * 14] : null
  function inset([x, y]: [number, number], [towardX, towardY]: [number, number], radius: number) {
    const length = Math.hypot(towardX - x, towardY - y) || 1
    return [x + (towardX - x) / length * radius, y + (towardY - y) / length * radius]
  }
  const start = inset(from, middle ?? to, link.source.radius + 2)
  const end = inset(to, middle ?? from, link.target.radius + 4)
  return (middle ? [start, middle, end] : [start, end]).map((point) => point.join(',')).join(' ')
}

export function PaperSimilarityGraph({ graph, seedId, mode }: {
  graph: PaperGraphData; seedId: string; mode: 'similarity' | 'citations'
}) {
  const citation = mode === 'citations'
  const similarityPlot = useMemo(() => layout(graph), [graph])
  const timeline = useMemo(() => layoutCitationTimeline(graph.papers), [graph.papers])
  const citationLinks = useMemo(() => plotEdges(timeline.nodes, graph.citationEdges), [timeline, graph.citationEdges])
  const { nodes, links } = citation ? { nodes: timeline.nodes, links: citationLinks } : similarityPlot
  const marker = useId(), clip = useId()
  const [paperId, setPaperId] = useState(seedId)
  const [pickedEdge, setPicked] = useState<{ mode: typeof mode; edge: PlotEdge }>()
  const [zoom, setZoom] = useState<{ mode: typeof mode; view: typeof fit }>()
  const drag = useRef<{ pointer: number; x: number; y: number; ratio: number; view: typeof fit }>(null)
  const view = zoom?.mode === mode ? zoom.view : fit
  const setView = (next: typeof fit) => setZoom({ mode, view: next })
  const picked = pickedEdge?.mode === mode ? pickedEdge.edge : undefined
  const inspect = (edge: PlotEdge) => setPicked({ mode, edge })
  const selected = nodes.find((paper) => paper.id === paperId) ?? nodes[0]
  const years = nodes.flatMap((paper) => paper.year == null ? [] : [paper.year])
  const firstYear = Math.min(...years), lastYear = Math.max(...years)

  if (!selected) {
    return <p className="mt-4 text-sm text-ink-soft">OpenAlex did not return any papers for this graph.</p>
  }

  const publicationDate = timeline.nodes.find(({ id }) => id === selected.id)?.dateLabel
  const related = links.filter(({ source, target }) => source === selected || target === selected)
    .sort((a, b) => (b.similarity?.score ?? 0) - (a.similarity?.score ?? 0))
  const selectPaper = (paper: PlotPaper) => { setPaperId(paper.id); setPicked(undefined) }
  const direction = new Set(graph.citationEdges.map(({ source, target }) => `${source}:${target}`))
  const relation = (id: string): keyof typeof colors => {
    if (id === seedId) return 'seed'
    const reference = direction.has(`${seedId}:${id}`), citing = direction.has(`${id}:${seedId}`)
    return reference && citing ? 'mutual' : reference ? 'reference' : citing ? 'citing' : 'indirect'
  }
  const bounds = citation ? { left: 0, top: 6, width: 760, height: timeline.bottom + 42 } : similarityPlot
  const point = (paper: PlotPaper): [number, number] => [paper.x * view.scale + view.x, paper.y * (citation ? 1 : view.scale) + view.y]
  const zoomBy = (factor: number) => {
    const scale = Math.min(3, Math.max(.75, view.scale * factor))
    const ratio = scale / view.scale
    const cx = bounds.left + bounds.width / 2, cy = bounds.top + bounds.height / 2
    setView({ scale, x: cx + (view.x - cx) * ratio, y: citation ? view.y : cy + (view.y - cy) * ratio })
  }
  const tint = (paper: PlotPaper) => {
    if (paper.year == null) return 'var(--color-surface)'
    const age = firstYear === lastYear ? .5 : (paper.year - firstYear) / (lastYear - firstYear)
    return `oklch(${.97 - .37 * age} ${.02 + .10 * age} ${colors[relation(paper.id)][3]})`
  }

  const plotLabel = citation ? 'Paper citation map' : 'Paper similarity map'
  const toolbarButton = 'inline-flex min-h-8 items-center rounded border border-line px-2 text-xs hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand'
  return <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(13rem,29%)]">
    <figure className="min-w-0 overflow-hidden rounded-lg border border-line bg-canvas">
      {citation && <>
        <div className="flex flex-wrap items-center justify-between gap-1 border-b border-line bg-surface px-2.5 py-1.5 text-xs text-ink-soft">
          <span>{nodes.length} papers · {links.length} citations · {nodes.filter(({ id }) => relation(id) === 'indirect').length} indirect</span>
          <div role="group" aria-label="Graph zoom" className="flex gap-1">
            <button type="button" className={toolbarButton} aria-label="Zoom out" onClick={() => zoomBy(.8)}><Minus size={14} aria-hidden /></button>
            <button type="button" className={toolbarButton} aria-label="Zoom in" onClick={() => zoomBy(1.25)}><Plus size={14} aria-hidden /></button>
            <button type="button" className={toolbarButton} onClick={() => setView(fit)}>Fit</button>
          </div>
        </div>
        <p className="border-b border-line bg-surface px-2.5 py-1.5 text-xs text-ink-soft">
          Arrows point to the cited paper. Select a paper to highlight its incoming and outgoing citations.
        </p>
      </>}
      <svg aria-label={plotLabel} data-citation-plot={citation ? 'timeline' : undefined}
        viewBox={`${bounds.left} ${bounds.top} ${bounds.width} ${bounds.height}`}
        className={citation ? 'block w-full touch-none select-none' : 'block h-64 w-full sm:h-96'}
        onPointerDown={(event) => {
          if (!citation || event.button !== 0 || (event.target as Element).closest('[role=button], [data-citation-edge]')) return
          const ratio = event.currentTarget.getScreenCTM()?.a
          if (!ratio) return
          drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, ratio, view }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const origin = drag.current
          if (origin?.pointer !== event.pointerId) return
          setView({ ...origin.view, x: origin.view.x + (event.clientX - origin.x) / origin.ratio,
            y: origin.view.y + (event.clientY - origin.y) / origin.ratio })
        }}
        onLostPointerCapture={() => { drag.current = null }}>
        {citation && <>
          <defs>
            <marker id={marker} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={6} markerHeight={6} orient="auto">
              <path d="M0 0 L10 5 L0 10 Z" fill="context-stroke" />
            </marker>
            <clipPath id={clip}>
              <rect x={timeline.left} y={timeline.top} width={timeline.right - timeline.left} height={timeline.bottom - timeline.top} />
            </clipPath>
          </defs>
          <g aria-hidden="true">
            <rect x={timeline.left} y={timeline.top} width={timeline.right - timeline.left}
              height={timeline.bottom - timeline.top} rx={5} className="fill-surface stroke-line" />
            {timeline.ticks.map(({ x, label }) => {
              const plottedX = x * view.scale + view.x
              return plottedX >= timeline.left && plottedX <= timeline.right && <g key={label} transform={`translate(${plottedX},0)`}>
                <line y1={timeline.top} y2={timeline.bottom} className="stroke-line" />
                <text y={timeline.bottom + 15} textAnchor="middle" className="fill-ink-soft text-[11px]">{label}</text>
              </g>
            })}
            <text x={380} y={timeline.bottom + 31} textAnchor="middle" className="fill-ink-soft text-[11px]">Publication date</text>
          </g>
        </>}
        <g clipPath={citation ? `url(#${clip})` : undefined}>
          <g aria-hidden="true">
          {links.map((edge) => {
            const { source, target, similarity } = edge
            const active = picked ? picked === edge : source === selected || target === selected
            const from = point(source), to = point(target)
            if (citation) {
              const points = citationPoints(from, to, edge, direction.has(`${target.id}:${source.id}`))
              return <g key={edgeKey(edge)} data-citation-edge={edgeKey(edge)} className="group cursor-pointer" onClick={() => inspect(edge)}>
                <polyline points={points} fill="none" strokeWidth={1.3} markerEnd={`url(#${marker})`}
                  className={active ? 'stroke-brand' : 'stroke-ink-soft opacity-10 group-hover:stroke-brand group-hover:opacity-100'} />
                <polyline points={points} fill="none" stroke="transparent" strokeWidth={9} />
              </g>
            }
            return <line key={edgeKey(edge)} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]}
              strokeWidth={1 + (similarity?.score ?? 0) * 1.6} onClick={() => inspect(edge)}
              className={active ? 'cursor-pointer stroke-brand' : 'cursor-pointer stroke-ink-soft/35 hover:stroke-brand'} />
          })}
          </g>
          {nodes.map((paper) => <g key={paper.id} role="button" aria-label={paper.title}
          aria-pressed={paper === selected && !picked} tabIndex={0} onClick={() => selectPaper(paper)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectPaper(paper) }
          }}
          transform={`translate(${point(paper).join(',')})`} className="cursor-pointer focus-visible:outline-2 focus-visible:outline-brand">
          <title>{paper.title} · {paper.dateLabel ?? paper.year ?? 'Unknown year'} · {colors[relation(paper.id)][2]}</title>
          <circle aria-hidden cx={0} cy={0} r={Math.max(paper.radius, 13)} fill="transparent" />
          <circle aria-hidden r={paper.radius} fill={tint(paper)}
            strokeWidth={paper === selected || paper.id === seedId ? 2.8 : 1.2}
            stroke={colors[relation(paper.id)][1]}
            strokeDasharray={paper.year == null ? '2 2' : undefined} />
          </g>)}
          {citation && <text x={point(selected)[0]} y={point(selected)[1] - selected.radius - 7}
            textAnchor="middle" paintOrder="stroke" strokeWidth={3}
            className="pointer-events-none fill-ink stroke-surface text-[10px]">
            {selected.title.length > 40 ? `${selected.title.slice(0, 39)}…` : selected.title}
          </text>}
        </g>
      </svg>
      <figcaption className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line px-2.5 py-1.5 text-xs text-ink-soft">
        {Object.entries(colors).filter(([key]) => key !== 'mutual' || nodes.some((paper) => relation(paper.id) === 'mutual'))
          .map(([key, [fill, stroke, label]]) => <span key={key} className="inline-flex items-center gap-1">
            <span className="size-2.5 rounded-full border" style={{ background: fill, borderColor: stroke }} aria-hidden />
            {label}
          </span>)}
        {citation ? <span>Arrow = indexed citation</span> : <span>Thicker line = more similar</span>}
        <span>Size = citations</span>
        {years.length > 0 && <span className="flex basis-full items-center gap-1">
          Publication year: {firstYear}{firstYear !== lastYear && <>
            <span aria-hidden className="h-2.5 w-16 rounded-full border border-line-strong"
              style={{ background: 'linear-gradient(to right, oklch(.97 0 0), oklch(.60 0 0))' }} />{lastYear}
          </>}
        </span>}
        {years.length < nodes.length && <span className="inline-flex items-center gap-1">
          <span aria-hidden className="size-2.5 rounded-full border border-dashed border-ink-soft bg-surface" />Unknown year
        </span>}
      </figcaption>
    </figure>
    <aside className="min-w-0 self-start rounded-lg border border-line p-3 text-sm" aria-label="Paper details" aria-live="polite">
      {picked ? <>
        {picked.similarity ? <>
          <h3 className="font-sans text-base font-semibold">Why these papers are linked</h3>
          <p className="mt-1 break-words">{picked.source.title} · {picked.target.title}</p>
          <p className="mt-2 text-ink-soft">Score: {picked.similarity.score.toFixed(3)} / 2</p>
          <p className="text-ink-soft">{picked.similarity.sharedReferences} shared references · {picked.similarity.sharedCitations} papers citing both in the sample</p>
        </> : <>
          <h3 className="font-sans text-base font-semibold">Citation direction</h3>
          <p className="mt-1 break-words">{picked.source.title}</p>
          <p className="text-ink-soft">↓ cites</p>
          <p className="break-words">{picked.target.title}</p>
        </>}
        <button type="button" className="mt-2 text-brand underline" onClick={() => setPicked(undefined)}>Back to paper</button>
      </> : <>
        <h3 className="break-words font-sans text-base font-semibold">{selected.title}</h3>
        <p className="mt-1 text-xs text-ink-soft">{publicationDate ?? 'Unknown date'} · {selected.citationCount?.toLocaleString() ?? 'Unknown'} citations</p>
        <p className="text-xs text-ink-soft">{colors[relation(selected.id)][2]}</p>
        <a className="mt-2 inline-flex items-center gap-1 text-xs text-brand underline"
          href={`https://openalex.org/${encodeURIComponent(selected.id)}`} target="_blank" rel="noreferrer">
          Open in OpenAlex <ExternalLink aria-hidden size={11} />
        </a>
        <h4 className="mt-3 text-xs font-semibold">{citation ? 'Citations in this view' : 'Similarity links'}</h4>
        {related.length ? <ul className="mt-1 max-h-52 space-y-1 overflow-y-auto">
          {related.map((edge) => <li key={edgeKey(edge)}>
            <button type="button" className="w-full break-words rounded-md border border-line p-1.5 text-left text-xs hover:bg-brand-soft"
              onClick={() => inspect(edge)}>{citation && (edge.source === selected ? 'Cites: ' : 'Cited by: ')}
              {(edge.source === selected ? edge.target : edge.source).title}</button>
          </li>)}
        </ul> : <p className="mt-1 text-xs text-ink-soft">
          {citation ? 'No indexed citations to or from the other displayed papers.' : 'No similarity links to the other displayed papers.'}
        </p>}
      </>}
    </aside>
  </div>
}
