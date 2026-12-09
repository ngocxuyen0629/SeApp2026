import type { Evidence, Paper, ProjectBundle } from '@/types'
import { citeKey } from '@/lib/outline'

export const KIND_LABEL: Record<Evidence['kind'], string> = {
  limitation: 'Limitation', finding: 'Finding', method: 'Method', future_work: 'Future work', context: 'Context',
  supporting: 'Supports a gap', counter: 'Challenges a gap',
}

export interface EvidenceFilter { query: string; kind: Evidence['kind'] | 'all'; verification: Evidence['verification'] | 'all' }

/** Evidence that matches the text (quote, location, paper title or authors) and both filters. */
export function filterEvidence(b: ProjectBundle, f: EvidenceFilter): Evidence[] {
  const q = f.query.trim().toLowerCase()
  const paper = (id: string) => b.papers.find((p) => p.id === id)
  return b.evidence.filter((e) => {
    if (f.kind !== 'all' && e.kind !== f.kind) return false
    if (f.verification !== 'all' && e.verification !== f.verification) return false
    if (!q) return true
    const p = paper(e.paperId)
    return `${e.quote} ${e.claim ?? ''} ${e.location ?? ''} ${p?.title ?? e.external?.title ?? ''} ${p?.authors.join(' ') ?? ''}`.toLowerCase().includes(q)
  })
}

/** Share of evidence quotes the user verified, and share that carry a real location in the source. */
export function evidenceStats(b: ProjectBundle) {
  const total = b.evidence.length
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0)
  const verified = b.evidence.filter((e) => e.verification === 'verified').length
  const located = b.evidence.filter((e) => !!e.location).length
  const rejected = b.evidence.filter((e) => e.verification === 'rejected').length
  return { total, verified, located, rejected, verifiedPct: pct(verified), locatedPct: pct(located) }
}

const bibEscape = (s: string) => s.replace(/[{}\\]/g, '')

export function toBibTeX(papers: Paper[]): string {
  return papers.map((p) => [
    `@article{${citeKey(p)},`,
    `  title = {${bibEscape(p.title)}},`,
    `  author = {${p.authors.map(bibEscape).join(' and ') || 'Unknown'}},`,
    `  year = {${p.year}},`,
    p.venue && `  journal = {${bibEscape(p.venue)}},`,
    p.doi && `  doi = {${p.doi}},`,
    '}',
  ].filter(Boolean).join('\n')).join('\n\n') + '\n'
}

export function downloadText(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}
