/**
 * Data access for the UI. Projects, papers, analyses and literature search go to the backend
 * (`/api/projects/**`). Gaps, directions and the clarifying conversation have no endpoints yet,
 * so they stay empty / local to the session.
 */
import type {
  ChatMessage, Direction, Evidence, Gap, MatrixCell, MatrixFieldKey, Paper, PaperAnalysis, PaperRank, ProjectBundle, ProjectSummary,
  StageId, StageState, StageStatus,
} from '@/types'
import { ApiError, apiRequest } from './http'

const delay = <T,>(value: T, ms: number) => new Promise<T>((r) => setTimeout(() => r(value), ms))

/** Conversations of projects created or continued in this session (no chat endpoint yet). */
const savedMessages = new Map<string, ChatMessage[]>()

/** Verification results per project (M6). Kept here because /projects/:id has no gap endpoints yet. */
const verifiedGaps = new Map<string, Gap[]>()
const verifiedDirections = new Map<string, Direction[]>()

export type ResultsTab = 'papers' | 'matrix' | 'gaps' | 'directions'
export interface AgentReply { message: ChatMessage; tab?: ResultsTab; reload?: boolean }

// ---- backend shapes -------------------------------------------------------------------------

interface StageDto { stage: string; status: string; completionNote: string | null }
interface ProjectDto {
  id: string; title: string; originalIdea: string; domain: string | null; currentStage: string
  paperCount: number; gapCount: number; stages: StageDto[]; updatedAt: string
}
interface PaperDto {
  id: string; title: string; doi: string | null; abstractText: string | null; publicationYear: number | null
  publicationVenue: string | null; sourceUrl: string | null; citationCount: number | null
  evidenceLevel: string | null; authors: string[]
}
interface EvidenceDto {
  id: string; field: string; text: string; location: string | null; type: string
  verificationStatus: string; paperId: string
}
interface FieldDto { value: string; reported: boolean; evidence: EvidenceDto[] }
interface AnalysisDto { createdAt: string; fields: Record<string, FieldDto> }
interface PaperDetailDto {
  paper: PaperDto; relevanceStatus: string; readingStatus: string; userNote: string | null; analysis: AnalysisDto | null
}
interface MatrixDto { rows: { paper: { id: string }; rank: PaperRank | null }[] }
interface SearchDto { results: { paper: PaperDto }[] }

// ---- mapping --------------------------------------------------------------------------------

const STAGE_IDS: Record<string, StageId> = {
  IDEA_CLARIFICATION: 'clarify', LITERATURE_DISCOVERY: 'literature', PAPER_ANALYSIS: 'understand',
  GAP_DISCOVERY: 'gaps', GAP_VERIFICATION: 'validate', DIRECTION_SELECTION: 'direction',
}
const stageId = (s: string): StageId => STAGE_IDS[s] ?? 'idea'
const stageStatus = (s: string) => s.toLowerCase() as StageStatus

function toSummary(p: ProjectDto): ProjectSummary {
  const stages: StageState[] = [
    { id: 'idea', status: 'completed' },
    ...p.stages.map((s) => ({ id: stageId(s.stage), status: stageStatus(s.status), note: s.completionNote ?? undefined })),
  ]
  return {
    id: p.id, title: p.title, originalIdea: p.originalIdea, domain: p.domain ?? '',
    currentStage: stageId(p.currentStage), updatedAt: p.updatedAt, paperCount: p.paperCount, gapCount: p.gapCount, stages,
  }
}

const SELECTION: Record<string, Paper['selection']> = {
  UNREVIEWED: 'candidate', NEEDS_REVIEW: 'candidate', SELECTED: 'selected', REJECTED: 'excluded',
}
const READ: Record<string, Paper['readStatus']> = { UNREAD: 'unread', READING: 'reading', READ: 'read', NEEDS_REVISIT: 'unread' }
const SELECTION_OUT: Record<Paper['selection'], string> = { candidate: 'UNREVIEWED', selected: 'SELECTED', excluded: 'REJECTED' }
const READ_OUT: Record<Paper['readStatus'], string> = { unread: 'UNREAD', reading: 'READING', read: 'READ' }

function toPaper(d: PaperDetailDto, rank?: PaperRank): Paper {
  const p = d.paper
  const level = p.evidenceLevel === 'abstract_only' || p.evidenceLevel === 'metadata_only' ? p.evidenceLevel : 'full_text'
  return {
    id: p.id, title: p.title, authors: p.authors ?? [], year: p.publicationYear ?? 0, venue: p.publicationVenue ?? '',
    doi: p.doi, url: p.sourceUrl ?? (p.doi ? `https://doi.org/${p.doi}` : ''), citations: p.citationCount ?? 0,
    relevance: 0, abstract: p.abstractText ?? '', level,
    selection: SELECTION[d.relevanceStatus] ?? 'candidate', readStatus: READ[d.readingStatus] ?? 'unread', tags: [], rank,
  }
}

const FIELD_KEYS: Record<string, MatrixFieldKey> = {
  research_problem: 'problem', research_objective: 'objective', target_context: 'context',
  dataset_or_sample: 'dataset', methodology: 'methodology', evaluation_metrics: 'metrics',
  main_findings: 'findings', limitations: 'limitations', future_work: 'futureWork',
}
const ALL_KEYS: MatrixFieldKey[] = [
  'problem', 'objective', 'context', 'sample', 'methodology', 'dataset', 'metrics', 'findings', 'limitations', 'futureWork',
]
const EVIDENCE_KIND: Record<string, Evidence['kind']> = {
  AUTHOR_LIMITATION: 'limitation', RESEARCH_FINDING: 'finding', METHODOLOGY: 'method', DATASET: 'method', FUTURE_WORK: 'future_work',
}
const VERIFICATION: Record<string, Evidence['verification']> = { VERIFIED: 'verified', UNVERIFIED: 'unchecked' }

function toAnalysis(paperId: string, a: AnalysisDto, evidence: Evidence[]): PaperAnalysis {
  const cells = Object.fromEntries(
    ALL_KEYS.map((k) => [k, { value: null, origin: 'extracted' } as MatrixCell]),
  ) as Record<MatrixFieldKey, MatrixCell>
  for (const [name, f] of Object.entries(a.fields)) {
    const key = FIELD_KEYS[name]
    if (!key) continue
    cells[key] = { value: f.reported ? f.value : null, origin: 'extracted', evidenceId: f.evidence?.[0]?.id }
    for (const e of f.evidence ?? []) {
      evidence.push({
        id: e.id, paperId, quote: e.text, location: e.location ?? undefined,
        kind: EVIDENCE_KIND[e.type] ?? 'context', verification: VERIFICATION[e.verificationStatus] ?? 'unverifiable',
      })
    }
  }
  return { paperId, cells, extractedAt: a.createdAt }
}

// ---- projects -------------------------------------------------------------------------------

export async function listProjects(): Promise<ProjectSummary[]> {
  return (await apiRequest<ProjectDto[]>('GET', '/projects')).map(toSummary)
}

/** Resolves to null when the project does not exist (or is not the user's). */
export async function getProject(id: string): Promise<ProjectBundle | null> {
  let project: ProjectDto
  let details: PaperDetailDto[]
  let matrix: MatrixDto | null
  try {
    ;[project, details, matrix] = await Promise.all([
      apiRequest<ProjectDto>('GET', `/projects/${id}`),
      apiRequest<PaperDetailDto[]>('GET', `/projects/${id}/papers`),
      // Ranking is a nicety: the project still opens without it.
      apiRequest<MatrixDto>('GET', `/projects/${id}/matrix`).catch(() => null),
    ])
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null
    throw e
  }
  const summary = toSummary(project)
  const ranks = new Map(matrix?.rows.flatMap((r) => (r.rank ? [[r.paper.id, r.rank] as const] : [])))
  const evidence: Evidence[] = []
  const analyses = details.flatMap((d) => (d.analysis ? [toAnalysis(d.paper.id, d.analysis, evidence)] : []))
  return {
    project: summary, profile: [], messages: savedMessages.get(id) ?? [], papers: details.map((d) => toPaper(d, ranks.get(d.paper.id))), analyses, evidence,
    gaps: verifiedGaps.get(id) ?? [], directions: verifiedDirections.get(id) ?? [], history: [],
    searchScope: { sources: [], queries: [], ranAt: summary.updatedAt, totalRetrieved: details.length },
  }
}

export function saveMessages(projectId: string, messages: ChatMessage[]) {
  savedMessages.set(projectId, messages)
}

/** Starts a project from a one-line idea; the agent opens with its first clarifying question. */
export async function createProject(
  input: string | { title: string; originalIdea: string; domain?: string },
): Promise<ProjectSummary> {
  const text = (typeof input === 'string' ? input : input.originalIdea).trim()
  const body = typeof input === 'string'
    ? { title: text.length > 60 ? `${text.slice(0, 57)}…` : text, originalIdea: text }
    : { ...input, originalIdea: text }
  const created = await apiRequest<ProjectDto>('POST', '/projects', body)
  savedMessages.set(created.id, [
    { id: 'u0', role: 'user', text },
    {
      id: 'a0', role: 'agent',
      text: 'Thanks, that is a good starting point. Who would you like to focus on?',
      options: ['University students', 'School students', 'Working professionals', 'I don’t know yet'],
      explain: 'Why I ask: the group you study changes which papers are relevant.',
    },
  ])
  return toSummary(created)
}

export async function patchPaper(projectId: string, paperId: string, patch: Partial<Pick<Paper, 'selection' | 'readStatus'>>) {
  await apiRequest('PATCH', `/projects/${projectId}/papers/${paperId}`, {
    relevanceStatus: patch.selection && SELECTION_OUT[patch.selection],
    readingStatus: patch.readStatus && READ_OUT[patch.readStatus],
  })
}

/** Searches the literature for the project idea and links every new hit to the project. Returns how many were added. */
async function findPapers(bundle: ProjectBundle): Promise<number> {
  const id = bundle.project.id
  const res = await apiRequest<SearchDto>('POST', `/projects/${id}/literature-searches`, { query: bundle.project.originalIdea })
  const known = new Set(bundle.papers.map((p) => p.id))
  const fresh = res.results.map((r) => r.paper.id).filter((pid) => !known.has(pid))
  await Promise.allSettled(fresh.map((pid) => apiRequest('POST', `/projects/${id}/papers/${pid}`)))
  return fresh.length
}

/**
 * Stand-in for the AI agent: routes a message to the matching backend action. Gap and direction
 * generation have no endpoints yet, so those say so.
 */
export async function askAgent(bundle: ProjectBundle, text: string): Promise<AgentReply> {
  const t = text.toLowerCase()
  const reply = (body: string, tab?: ResultsTab, options?: string[], reload?: boolean): AgentReply =>
    ({ message: { id: `a${Date.now()}`, role: 'agent', text: body, options }, tab, reload })

  if (/paper|bài|find|tìm|search/.test(t)) {
    try {
      const added = await findPapers(bundle)
      return reply(
        added > 0
          ? `I found ${added} new papers for “${bundle.project.originalIdea}”. Include or exclude any of them and I will keep that in mind.`
          : 'I searched again but found nothing new for this idea.',
        'papers', undefined, added > 0,
      )
    } catch {
      return reply('The literature search failed. Please try again in a moment.')
    }
  }
  if (/compare|matrix|so sánh|method/.test(t)) {
    return delay(bundle.analyses.length
      ? reply('I compared the analysed papers side by side. Empty cells mean the paper did not report it.', 'matrix')
      : reply('No paper has been analysed yet. Find papers first, then I can compare them.', undefined, ['Find papers']), 300)
  }
  if (/verify|kiểm chứng|phản biện|counter-evidence|counter search/.test(t)) {
    try {
      const gaps = await listGaps(bundle.project.id)
      if (!gaps.length) {
        return reply('No research gaps are recorded yet, so there is nothing to verify. Generate gaps first.', undefined, ['Suggest directions'])
      }
      const target = gaps[0]
      const res = await verifyGap(bundle.project.id, target.id)
      const extra = res.directions.length
        ? ` I also drafted ${res.directions.length} research direction${res.directions.length === 1 ? '' : 's'} — say "directions" to see them.`
        : ' No research direction was proposed for this verdict.'
      return reply(
        `I checked “${res.gap.title}” against ${res.paperCount} papers: ${res.gap.status.replace(/_/g, ' ').toLowerCase()}.${extra}`,
        'gaps', undefined, true)
    } catch {
      return reply('Gap verification failed (AI service or literature source). Please try again in a moment.')
    }
  }
  if (/gap|thiếu|khoảng trống/.test(t)) {
    try {
      const gaps = await listGaps(bundle.project.id)
      return reply(gaps.length
        ? `This project has ${gaps.length} gap${gaps.length === 1 ? '' : 's'}. Say "verify" and I will look for papers that challenge the strongest one.`
        : 'No research gaps are recorded yet. Generate gaps first.',
        gaps.length ? 'gaps' : undefined, gaps.length ? ['Verify the top gap'] : undefined)
    } catch {
      return reply('Could not load the gaps of this project.')
    }
  }
  if (/direction|hướng|idea|đề xuất|propose|suggest/.test(t)) {
    const directions = verifiedDirections.get(bundle.project.id) ?? []
    return delay(directions.length
      ? reply('Directions are ranked below — choose one and it is recorded as your research direction.', 'directions')
      : reply('There are no directions yet. Say "verify" to check a research gap first; verified gaps come with directions.', 'gaps'), 300)
  }
  return delay(reply(
    'I can find papers, compare them, look for research gaps, or propose directions. What would you like?',
    undefined, ['Find papers', 'Compare methods', 'Show research gaps', 'Suggest directions'],
  ), 300)
}

// ---- gap verification (M6) ------------------------------------------------------------------
// Reachable through the chat: "gap" lists recorded gaps, "verify" checks one against
// counter-evidence and drafts directions. Results survive reload within the session.

interface GapSummaryDto { id: string; title: string; description: string; gapType: string; verificationStatus: string; updatedAt: string }
interface AssessmentDto { value: number; rationale: string }
interface ReportPaperDto { provider: string; externalId: string | null; title: string; year: number | null; venue: string | null; doi: string | null; url: string | null; stance: string; claim: string; quote: string | null; confidence: number | null; evidenceId: string | null }
interface DirectionReportDto { id: string; title: string; researchQuestion: string; rationale: string; method: string; resources: string[]; contribution: string; uncertainties: string[]; novelty: number | null; noveltyRationale: string; feasibility: number | null; feasibilityRationale: string; impact: number | null; impactRationale: string; selection: string }
interface VerificationReportDto {
  gapId: string; gapTitle: string; gapDescription: string; status: string; reasoningSummary: string; knownLimitations: string[]
  insufficientEvidence: boolean; novelty: AssessmentDto | null; feasibility: AssessmentDto | null; impact: AssessmentDto | null
  papers: ReportPaperDto[]; directions: DirectionReportDto[]
}
interface SelectDirectionResponse { selection: string }

const GAP_STATUS: Record<string, Gap['status']> = {
  PROPOSED: 'candidate', UNDER_VERIFICATION: 'needs_verification', EVIDENCE_SUPPORTED: 'evidence_supported',
  UNSUPPORTED: 'refuted', CONTRADICTED: 'refuted', NEEDS_REVIEW: 'needs_verification',
}
const GAP_TYPE: Record<string, Gap['type']> = {
  POPULATION: 'Population', CONTEXT: 'Context', METHODOLOGICAL: 'Methodological', EVALUATION: 'Evaluation / Outcome',
  DATASET: 'Dataset', REPRODUCIBILITY: 'Replication',
}
const DIRECTION_STATUS: Record<string, Direction['selection']> = { SELECTED: 'selected', PROPOSED: 'proposed', REJECTED: 'dismissed', ALTERNATIVE: 'proposed' }

function toGapListItem(g: GapSummaryDto): Gap {
  return {
    id: g.id, title: g.title, description: g.description, type: GAP_TYPE[g.gapType] ?? 'Extension',
    status: GAP_STATUS[g.verificationStatus] ?? 'candidate', reasoning: '', links: [], relatedPaperIds: [],
    checks: [], counterSearches: [], knownLimitations: [], questions: [],
    iterations: { used: 0, max: 1 }, updatedAt: g.updatedAt,
  }
}

function applyReport(projectId: string, r: VerificationReportDto): { gap: Gap; directions: Direction[]; paperCount: number } {
  const gap: Gap = {
    id: r.gapId, title: r.gapTitle, description: r.gapDescription,
    type: 'Extension', status: GAP_STATUS[r.status] ?? 'needs_verification',
    reasoning: r.reasoningSummary,
    links: r.papers.filter((p) => p.evidenceId).map((p) => ({
      evidenceId: p.evidenceId!, relation: p.stance === 'CONTRADICTING' ? 'contradicting' : p.stance === 'SUPPORTING' ? 'supporting' : 'contextual',
      explanation: p.claim, claimKind: 'system_inference' as const,
    })),
    relatedPaperIds: [], checks: [], counterSearches: [],
    knownLimitations: r.knownLimitations.filter(Boolean), questions: r.directions.map((d) => d.researchQuestion),
    iterations: { used: 1, max: 1 }, stopReason: r.insufficientEvidence ? 'insufficient evidence' : undefined,
    updatedAt: new Date().toISOString(),
  }
  const directions: Direction[] = r.directions.map((d, i) => ({
    id: d.id, gapId: r.gapId, rank: i + 1, title: d.title, problemStatement: d.rationale,
    researchQuestion: d.researchQuestion, rationale: d.rationale, method: d.method,
    resources: d.resources, contribution: d.contribution, counterEvidence: [], uncertainties: d.uncertainties,
    novelty: { value: d.novelty ?? 3, rationale: d.noveltyRationale },
    feasibility: { value: d.feasibility ?? 3, rationale: d.feasibilityRationale },
    impact: { value: d.impact ?? 3, rationale: d.impactRationale },
    feasibilityFactors: [], selection: DIRECTION_STATUS[d.selection] ?? 'proposed',
  }))
  verifiedGaps.set(projectId, [
    ...(verifiedGaps.get(projectId) ?? []).filter((g) => g.id !== r.gapId),
    gap,
  ])
  verifiedDirections.set(projectId, directions)
  return { gap, directions, paperCount: r.papers.length }
}

/** Reads the gaps recorded for the project (read-only; richer views belong to M5). */
export async function listGaps(projectId: string): Promise<Gap[]> {
  const existing = verifiedGaps.get(projectId)
  const fresh = await apiRequest<GapSummaryDto[]>('GET', `/projects/${projectId}/gaps`)
  const cached = new Map(existing?.map((g) => [g.id, g]))
  const merged = fresh.map((g) => cached.get(g.id) ?? toGapListItem(g))
  verifiedGaps.set(projectId, merged)
  return merged
}

/** Runs the M6 verification for one gap and caches the report so the workspace can render it. */
export async function verifyGap(projectId: string, gapId: string): Promise<{ gap: Gap; directions: Direction[]; paperCount: number }> {
  const report = await apiRequest<VerificationReportDto>('POST', `/projects/${projectId}/gaps/${gapId}/verification`)
  return applyReport(projectId, report)
}

/** Persists the user's direction choice; failures stay silent because the chat keeps its own state. */
export async function persistDirection(projectId: string, directionId: string, selected: boolean) {
  await apiRequest<SelectDirectionResponse>('POST', `/projects/${projectId}/directions/${directionId}/selection`, { selected })
}
