import { useEffect, useState } from 'react'
import { loadMissingEvidence } from '@/api/client'
import { useProject } from '@/store/project'
import type { CitationAnchor, Evidence, EvidenceReference, Gap } from '@/types'
import { AgentText } from './AgentText'
import { validationCitation } from './M6Report'

export const GAP_EVIDENCE_RELATION = { supporting: 'Supports this claim', contradicting: 'Challenges this claim', contextual: 'Context' }

export function useGapSources(gap?: Gap) {
  const { bundle } = useProject()
  const projectId = bundle?.project?.id
  const localEvidence = bundle!.evidence
  const [extra, setExtra] = useState<{ projectId: string; items: Evidence[] }>()
  const checkedIds = new Set(gap?.verification?.papers.map((paper) => paper.evidenceId))
  const links = (gap?.links ?? []).filter((link) => !checkedIds.has(link.evidenceId))
  const needsEvidence = links.some((link) => !localEvidence.some((e) => e.id === link.evidenceId))
  useEffect(() => {
    if (!projectId || !needsEvidence) return
    let live = true
    loadMissingEvidence(projectId, localEvidence.map(({ id }) => id))
      .then((items) => { if (live) setExtra({ projectId, items }) })
      .catch(() => { if (live) setExtra(undefined) })
    return () => { live = false }
  }, [projectId, needsEvidence, localEvidence])

  const extraEvidence = extra?.projectId === projectId ? extra?.items : undefined
  const quotes = new Map([...(extraEvidence ?? []), ...localEvidence].map((e) => [e.id, e]))
  const papers = new Map(bundle!.papers.map((p) => [p.id, p]))
  const linkedEvidence = links.map((link, index) => {
    const evidence = quotes.get(link.evidenceId)
    const paper = evidence && papers.get(evidence.paperId)
    const reference: EvidenceReference | undefined = evidence && {
      label: `E${index + 1}`, evidenceId: evidence.id,
      title: paper?.title ?? evidence.external?.title ?? 'Source details unavailable',
      url: evidence.sourceUrl || evidence.external?.url || paper?.url || (paper?.doi ? `https://doi.org/${paper.doi}` : undefined),
      quote: evidence.quote, location: evidence.location, sectionUrl: evidence.sectionUrl,
    }
    return { link, evidence, paper, reference }
  })

  const references = new Map<string, EvidenceReference>()
  for (const reference of [...linkedEvidence.map((row) => row.reference), ...(gap?.verification?.papers ?? []).map(validationCitation)]) {
    if (reference?.evidenceId && reference.quote && !references.has(reference.evidenceId)) {
      references.set(reference.evidenceId, reference)
    }
  }
  const citedText = (text: string, source: 'discovery' | 'validation' | CitationAnchor[]) => {
    const anchors = typeof source !== 'string' ? source
      : source === 'discovery' ? gap?.verificationBrief?.citationAnchors : gap?.verification?.citationAnchors
    const insertions = new Map<number, Set<EvidenceReference>>()
    for (const anchor of anchors ?? []) {
      const start = text.indexOf(anchor.text)
      if (!anchor.text || start < 0 || start !== text.lastIndexOf(anchor.text)) continue
      const end = start + anchor.text.length
      const citations = insertions.get(end) ?? new Set<EvidenceReference>()
      for (const id of anchor.evidenceIds) {
        const reference = references.get(id)
        if (reference) citations.add(reference)
      }
      if (citations.size) insertions.set(end, citations)
    }
    let markdown = text
    const used = new Set<EvidenceReference>()
    for (const [end, citations] of [...insertions].sort(([a], [b]) => b - a)) {
      citations.forEach((citation) => used.add(citation))
      const markers = [...citations].map(({ label }) => `[[${label}]](#report-evidence-${label})`).join(' ')
      markdown = `${markdown.slice(0, end)} ${markers}${markdown.slice(end)}`
    }
    return <AgentText text={markdown} evidenceReferences={used.size ? [...used] : undefined} />
  }
  return { linkedEvidence, citedText }
}
