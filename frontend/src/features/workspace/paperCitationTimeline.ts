import type { CitationPaper } from '@/api/client'

const monthFormat = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const dayFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

function publication(paper: CitationPaper) {
  if (paper.publicationDate && /^\d{4}-\d{2}-\d{2}$/.test(paper.publicationDate)) {
    const time = Date.parse(paper.publicationDate)
    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === paper.publicationDate) {
      return { time, label: dayFormat.format(time) }
    }
  }
  if (paper.publicationPeriod && /^\d{4}-(0[1-9]|1[0-2])$/.test(paper.publicationPeriod)) {
    const [year, month] = paper.publicationPeriod.split('-').map(Number) as [number, number]
    const start = Date.UTC(year, month - 1, 1)
    return { time: (start + Date.UTC(year, month, 1)) / 2, label: monthFormat.format(start) }
  }
  if (paper.year) {
    return { time: (Date.UTC(paper.year, 0, 1) + Date.UTC(paper.year + 1, 0, 1)) / 2, label: String(paper.year) }
  }
  return { time: null, label: 'Unknown date' }
}

export type PlotPaper = CitationPaper & { x: number; y: number; radius: number; dateLabel?: string }

export function citationRadiusScale(papers: CitationPaper[]) {
  const maxCount = Math.max(1, ...papers.map((paper) => paper.citationCount ?? 0))
  return (paper: CitationPaper) => 7 + 10 * Math.sqrt(Math.max(0, paper.citationCount ?? 0) / maxCount)
}

export function layoutCitationTimeline(papers: CitationPaper[], viewport?: { width: number; height: number }) {
  const left = viewport ? 12 : 36
  const right = viewport ? viewport.width - 12 : 724
  const top = viewport ? 12 : 24
  const dates = papers.map(publication).flatMap(({ time }) => time == null ? [] : [time])
  const first = Math.min(...dates), last = Math.max(...dates)
  const unknown = dates.length < papers.length
  const start = left + 24
  const end = right - (unknown ? Math.min(120, (right - left) / 3) : 24)
  const unknownX = (end + right) / 2
  const dateX = (time: number) => first === last ? (start + end) / 2 : start + (time - first) / (last - first) * (end - start)
  const count = (paper: CitationPaper) => paper.citationCount ?? -1
  const ranked = [...papers].sort((a, b) => count(b) - count(a))
  const maxLog = Math.log10(Math.max(0, ...papers.map(count)) + 1) || 1
  const nodeRadius = citationRadiusScale(papers)
  const placed = new Map<string, PlotPaper>()
  let lastCount = Infinity
  let lastY = 0
  for (const paper of ranked) {
    const { time, label } = publication(paper)
    const share = Math.log10(Math.max(0, count(paper)) + 1) / maxLog
    const x = time == null ? unknownX : dateX(time)
    const radius = nodeRadius(paper)
    let y = Math.max(130 * (1 - share), lastY + (placed.size && count(paper) < lastCount ? 5 : 0))
    for (const point of placed.values()) {
      const dx = Math.abs(point.x - x) * .75
      const clearance = Math.max(14, point.radius + 5) + Math.max(14, radius + 5) + 2
      if (dx < clearance) y = Math.max(y, point.y + Math.sqrt(clearance ** 2 - dx ** 2))
    }
    placed.set(paper.id, { ...paper, x, y, radius, dateLabel: label })
    lastY = y
    lastCount = count(paper)
  }
  const firstY = placed.values().next().value?.y ?? 0
  const naturalHeight = Math.max(250, lastY - firstY + 80)
  const height = viewport ? viewport.height - top - 32 : naturalHeight
  const scaleY = Math.min(1, height / naturalHeight)
  const offset = top + (height - (firstY + lastY) * scaleY) / 2
  const nodes = papers.flatMap(({ id }) => {
    const point = placed.get(id)
    return point ? [{ ...point, y: point.y * scaleY + offset }] : []
  })
  const ticks: { x: number; label: string }[] = []
  if (dates.length) {
    const firstDate = new Date(first), lastDate = new Date(last)
    const firstMonth = firstDate.getUTCFullYear() * 12 + firstDate.getUTCMonth()
    const lastMonth = lastDate.getUTCFullYear() * 12 + lastDate.getUTCMonth()
    const step = Math.max(1, Math.ceil((lastMonth - firstMonth) / 7))
    ticks.push({ x: dateX(first), label: monthFormat.format(first) })
    for (let month = firstMonth + 1; month <= lastMonth; month += step) {
      const date = Date.UTC(Math.floor(month / 12), month % 12, 1)
      const x = dateX(date)
      if (x - ticks.at(-1)!.x >= 60) ticks.push({ x, label: monthFormat.format(date) })
    }
  }
  if (unknown) ticks.push({ x: unknownX, label: 'Unknown date' })
  return { nodes, left, right, top, bottom: top + height, ticks }
}
