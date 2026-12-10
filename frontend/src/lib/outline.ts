import type { Paper, ProjectBundle } from '@/types'

export interface Readiness { score: number; items: { label: string; percent: number; detail: string }[] }

/** Cite the selected papers, or the first eight eligible papers in project order. */
export function citablePapers(b: ProjectBundle): Paper[] {
  const live = b.papers.filter((p) => p.selection !== 'excluded' && !p.duplicateOf)
  const selected = live.filter((p) => p.selection === 'selected')
  return selected.length ? selected : live.slice(0, 8)
}

/** A short key such as rostova2024latency, used by \cite{…} and BibTeX. */
export function citeKey(p: Paper): string {
  const author = (p.authors[0] ?? 'anon').split(/\s+/).pop() ?? 'anon'
  const word = (p.title.split(/\s+/).find((w) => w.replace(/\W/g, '').length > 3) ?? 'paper')
  return `${author}${p.year}${word}`.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** The direction the user selected, else the best-ranked one. */
export function chosenDirection(b: ProjectBundle) {
  return b.directions.find((d) => d.selection === 'selected') ?? [...b.directions].filter((d) => d.selection !== 'dismissed').sort((x, y) => x.rank - y.rank)[0]
}

/** How ready the project is to be written up, from facts the project already records. */
export function readiness(b: ProjectBundle): Readiness {
  const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)
  const used = citablePapers(b)
  const d = chosenDirection(b)
  const items = [
    { label: 'Papers selected', percent: b.papers.some((p) => p.selection === 'selected') ? 100 : pct(used.length ? 1 : 0, 2) , detail: `${used.length} citable ${used.length === 1 ? 'paper' : 'papers'}` },
    { label: 'Gaps backed by evidence', percent: pct(b.gaps.filter((g) => g.status === 'evidence_supported').length, b.gaps.length), detail: `${b.gaps.filter((g) => g.status === 'evidence_supported').length} of ${b.gaps.length} gaps` },
    { label: 'Evidence verified', percent: pct(b.evidence.filter((e) => e.verification === 'verified').length, b.evidence.length), detail: `${b.evidence.filter((e) => e.verification === 'verified').length} of ${b.evidence.length} quotes` },
    { label: 'Direction chosen', percent: d?.selection === 'selected' ? 100 : d ? 50 : 0, detail: d ? (d.selection === 'selected' ? 'Selected' : 'Proposed, not chosen yet') : 'No direction yet' },
  ]
  return { score: Math.round(items.reduce((n, i) => n + i.percent, 0) / items.length), items }
}
