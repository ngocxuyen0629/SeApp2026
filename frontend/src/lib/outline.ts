import type { Paper, ProjectBundle } from '@/types'

export type OutlineKind = 'paper'
export type CiteStyle = 'ieee' | 'bibtex'

export const OUTLINE_KINDS: { id: OutlineKind; label: string; hint: string }[] = [
  { id: 'paper', label: 'Journal paper (IMRaD)', hint: 'Introduction, related work, method, evaluation, discussion' },
]

export interface OutlineSub { id: string; title: string; text: string; /** false when the project has nothing to put here yet. */ filled: boolean }
export interface OutlineSection {
  id: string
  title: string
  /** A rough length target, e.g. "~1,200 words". */
  target?: string
  intro?: string
  subs: OutlineSub[]
  paperIds: string[]
}
export interface Outline {
  kind: OutlineKind
  title: string
  abstract: { text: string; filled: boolean }
  keywords: string[]
  sections: OutlineSection[]
}

export interface Readiness { score: number; items: { label: string; percent: number; detail: string }[] }

const EMPTY = 'Not available yet. Complete the earlier steps of the project to fill this in.'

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

/** The direction to write about: the one the user selected, else the best-ranked one. */
export function chosenDirection(b: ProjectBundle) {
  return b.directions.find((d) => d.selection === 'selected') ?? [...b.directions].filter((d) => d.selection !== 'dismissed').sort((x, y) => x.rank - y.rank)[0]
}

const sub = (id: string, title: string, text: string | undefined | null): OutlineSub => {
  const filled = !!text && text.trim().length > 0
  return { id, title, text: filled ? text!.trim() : EMPTY, filled }
}
const profileValue = (b: ProjectBundle, ...keys: string[]) =>
  b.profile.find((f) => keys.includes(f.key) && f.value.trim() && f.status !== 'missing')?.value

/** Builds an outline purely from what the project already holds. Nothing is invented: empty parts say so. */
export function buildOutline(b: ProjectBundle, kind: OutlineKind): Outline {
  const d = chosenDirection(b)
  const papers = citablePapers(b)
  const ids = papers.map((p) => p.id)
  const supported = b.gaps.filter((g) => g.status === 'evidence_supported')
  const gaps = supported.length ? supported : b.gaps.filter((g) => g.status !== 'refuted')
  const gapPapers = (...pool: string[][]) => [...new Set(pool.flat())].filter((id) => ids.includes(id))
  const gapIds = gapPapers(...gaps.map((g) => g.relatedPaperIds))
  const methodIds = b.analyses.filter((a) => a.cells.methodology.value && ids.includes(a.paperId)).map((a) => a.paperId)

  const title = d?.title ?? b.project.title
  const problem = d?.problemStatement ?? profileValue(b, 'problem', 'research_problem') ?? b.project.originalIdea
  const rq = d?.researchQuestion ?? profileValue(b, 'research_question', 'objective')
  const gapText = gaps.length ? gaps.map((g) => `${g.title}: ${g.description}`).join('\n') : undefined
  const limits = [...new Set(gaps.flatMap((g) => g.knownLimitations))].join('\n') || undefined
  const counter = d?.counterEvidence.join('\n') || undefined
  const resources = d?.resources.join('\n') || undefined
  const uncertain = d?.uncertainties.join('\n') || undefined

  const S = (id: string, title: string, subs: OutlineSub[], paperIds: string[], target?: string, intro?: string): OutlineSection =>
    ({ id, title, target, intro, subs, paperIds })

  const sections: Record<OutlineKind, OutlineSection[]> = {
    paper: [
      S('s1', 'Introduction and research motivation', [
        sub('1.1', 'Context and problem', problem),
        sub('1.2', 'Research gap', gapText),
        sub('1.3', 'Research question and contributions', [rq, d?.contribution].filter(Boolean).join('\n')),
      ], gapIds),
      S('s2', 'Related work', [
        sub('2.1', 'Prior studies', papers.map((p) => `${p.title} (${p.year})`).join('\n')),
        sub('2.2', 'Positioning against the gap', d?.rationale ?? gapText),
      ], ids),
      S('s3', 'Proposed method', [
        sub('3.1', 'Approach', d?.method),
        sub('3.2', 'Resources and data', resources),
      ], methodIds),
      S('s4', 'Evaluation', [
        sub('4.1', 'Planned metrics and benchmark', undefined),
        sub('4.2', 'Counter-evidence from prior work', counter),
      ], methodIds),
      S('s5', 'Discussion and limitations', [
        sub('5.1', 'Limitations and risks', [limits, uncertain].filter(Boolean).join('\n')),
      ], gapIds),
      S('s6', 'Conclusion', [sub('6.1', 'Summary and future work', d?.contribution)], []),
    ],
  }

  const kw = b.clarification?.keywords.core ?? []
  const abstractParts = [problem, d?.method && `We propose: ${d.method}`, d?.contribution].filter(Boolean)
  return {
    kind, title,
    abstract: { text: abstractParts.join(' ') || EMPTY, filled: abstractParts.length > 0 },
    keywords: kw.length ? kw : [b.project.domain].filter(Boolean),
    sections: sections[kind],
  }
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

const cite = (p: Paper, n: number, style: CiteStyle) => (style === 'ieee' ? `[${n}]` : `\\cite{${citeKey(p)}}`)

/** The outline as Markdown, ready to paste into a document. */
export function toMarkdown(o: Outline, b: ProjectBundle, style: CiteStyle, deep: boolean): string {
  const all = citablePapers(b)
  const out: string[] = [`# ${o.title}`, '', '## Abstract', '', o.abstract.text, '']
  if (o.keywords.length) out.push(`**Keywords:** ${o.keywords.join(', ')}`, '')
  o.sections.forEach((s, i) => {
    out.push(`## ${i + 1}. ${s.title}${s.target ? ` (${s.target})` : ''}`, '')
    const cites = s.paperIds.map((id) => all.findIndex((p) => p.id === id)).filter((n) => n >= 0).map((n) => cite(all[n], n + 1, style))
    if (deep) s.subs.forEach((x) => { out.push(`### ${x.id} ${x.title}`, '', x.filled ? x.text : `_${x.text}_`, '') })
    else out.push(s.subs.filter((x) => x.filled).map((x) => x.text).join('\n\n') || `_${EMPTY}_`, '')
    if (cites.length) out.push(`Sources: ${cites.join(' ')}`, '')
  })
  if (all.length) {
    out.push('## References', '')
    all.forEach((p, i) => out.push(style === 'ieee'
      ? `[${i + 1}] ${p.authors.join(', ') || 'Unknown'}, "${p.title}," ${p.venue || 'n.p.'}, ${p.year}.${p.doi ? ` doi:${p.doi}` : ''}`
      : `- \\cite{${citeKey(p)}}: ${p.authors.join(', ') || 'Unknown'}. ${p.title}. ${p.venue || 'n.p.'}, ${p.year}.`))
    out.push('')
  }
  return out.join('\n')
}
