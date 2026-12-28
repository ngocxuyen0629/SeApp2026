import { isQuerySet } from '@/lib/searchQueries'
/**
 * Data access for the UI. Everything goes to the backend (`/api/projects/**`): projects, papers, analyses,
 * literature search, the clarifying conversation (M2), gaps and directions (M5) and the journey history.
 */
import type {
  ChatMessage, Direction, Evidence, Gap, MatrixCell, MatrixFieldKey, Paper, PaperAnalysis, PaperRank, ProjectBundle, ProjectSummary,
  StageId, StageState, StageStatus,
} from '@/types'
import { isClarifying } from '@/lib/progress'
import { MAX_COMPARISON_PAPERS } from '@/lib/comparison'
import { ApiError, apiBlob, apiEventStream, apiRequest } from './http'
import { demo, demoEnabled } from './demo'
import {
  DIRECTION_OUT, DIRECTION_STATUS, GAP_STATUS, GAP_VERDICT, JOURNEY_STAGE_OUT, replyFromView, toChatMessage, toDirection, toGap, toHistory, toJourney, toProfile,
  toProfileMeta, toClarification, toGapType,
  type ClarificationMessageDto, type ClarificationView, type DirectionDto, type GapDto, type HistoryEventDto, type JourneyDto,
} from './mappers'

export type ResultsTab = 'overview' | 'profile' | 'papers' | 'matrix' | 'gaps' | 'directions' | 'activity'
export interface CitationPaper {
  id: string; title: string; year: number | null; citationCount: number | null; publicationPeriod: string | null
  publicationDate?: string | null
}
export interface PaperGraphData {
  papers: CitationPaper[]; edges: SimilarityEdge[]; citationEdges: CitationEdge[]
}
export interface CitationEdge { source: string; target: string }
export interface SimilarityEdge extends CitationEdge {
  score: number; sharedReferences: number; sharedCitations: number
}

export async function getPaperGraph(projectId: string, paper: Omit<CitationPaper, 'publicationPeriod'>) {
  const result = await apiRequest<{
    paperId: string
    similarity?: PaperGraphData
    publicationPeriod?: string | null
    citations?: CitationPaper[]
    references?: CitationPaper[]
  }>(
    'GET', `/projects/${projectId}/papers/${paper.id}/citation-graph?similarity=true`,
  )
  if (result?.similarity?.citationEdges) {
    return { seedId: result.paperId, graph: result.similarity, similarityAvailable: true }
  }
  const citations = Array.isArray(result?.citations) ? result.citations : undefined
  const cited = Array.isArray(result?.references) ? result.references : undefined
  if (!result?.paperId || (!citations && !cited)) {
    throw new Error('OpenAlex did not return a paper graph.')
  }

  // The citations-only response has direct links to and from the selected paper.
  const seedId = result.paperId
  const citing = new Map((citations ?? []).filter(({ id }) => id !== seedId).map((item) => [item.id, item]))
  const references = new Map((cited ?? []).filter(({ id }) => id !== seedId).map((item) => [item.id, item]))
  const related = new Map([...citing, ...references])
  const graph: PaperGraphData = {
    papers: [{ ...paper, id: seedId, publicationPeriod: result.publicationPeriod ?? null }, ...related.values()],
    edges: [],
    citationEdges: [
      ...Array.from(citing.keys(), (source) => ({ source, target: seedId })),
      ...Array.from(references.keys(), (target) => ({ source: seedId, target })),
    ],
  }
  return { seedId, graph, similarityAvailable: false }
}

export interface AgentReply { message: ChatMessage; tab?: ResultsTab; reload?: boolean }
export type AgentUpdate =
  | { type: 'status'; text: string; scope?: 'clarification' | 'workflow'; fallback?: boolean }
  | { type: 'text'; delta: string }
  | { type: 'reset' }
  | { type: 'paper-analysis-status'; projectId: string; paperId: string; text: string; start?: boolean; failed?: boolean; fallback?: boolean }
  | { type: 'paper-analysis-saved'; projectId: string; analysis: PaperAnalysis; evidence: Evidence[] }
type UpdateAgent = (update: AgentUpdate) => void

const WORKFLOW_PHASE: Record<string, string> = {
  model_fallback: 'Continuing with the fallback model…',
  resolve_source: 'Locating the full text or abstract…',
  parse_attached_pdf: 'Reading the attached PDF…',
  extract_full_text: 'Extracting findings from the full text…',
  extract_abstract: 'Extracting findings from the abstract…',
  validate_evidence: 'Checking quotes against the source…',
  metadata_only: 'No readable text found; using paper metadata…',
  saving_analysis: 'Saving the paper analysis…',
  collect_comparison_evidence: 'Collecting source quotes for Key findings…',
  write_key_findings: 'Writing the cited comparison summary…',
  check_key_findings_citations: 'Checking that Key findings cite each paper with usable evidence…',
  repair_key_findings: 'Adding citations for papers missing from Key findings…',
  saving_key_findings: 'Saving Key findings…',
  generate_candidates: 'Finding potential gaps in the compared papers…',
  compare_candidates: 'Checking candidates against all compared papers…',
  build_verification_brief: 'Preparing evidence and questions for each gap…',
  validate_output: 'Checking the gap results…',
  guard_citations: 'Checking that each proposed gap has a source citation…',
  repair_output: 'Correcting the gap result format…',
  saving_gaps: 'Saving the research gaps…',
  planning: 'Preparing searches for evidence…',
  searching: 'Searching for relevant papers…',
  classifying: 'Checking how the papers relate to this gap…',
  assessing: 'Assessing the evidence and scope of the gap…',
  confirm_counterexample: 'Checking whether a paper directly contradicts the gap…',
  check_verification_scope: 'Checking whether the evidence matches each condition of the gap…',
  recheck_named_abstract: 'Rechecking the abstract of the paper named in the gap…',
  repair_verification_citations: 'Repairing verification report citations…',
  guard_verification_citations: 'Checking the report’s source citations…',
  finding_html: 'Looking for an ar5iv full-text version…',
  finding_pdf: 'Looking for an open-access PDF…',
  downloading_pdf: 'Downloading the PDF…',
  reading_html: 'Checking evidence in the HTML full text…',
  reading_pdf: 'Checking evidence in the PDF…',
  validating: 'Checking evidence against the source…',
  directions: 'Preparing research directions…',
  guard_direction_citations: 'Checking that each direction cites a source…',
  repair_direction_citations: 'Repairing citations for the affected directions…',
  saving_verification: 'Saving the verification report…',
}

type WorkflowProgress = (text: string, phase?: string) => void

function workflowProgress(update: UpdateAgent): WorkflowProgress {
  return (text, phase) => update({
    type: 'status', scope: 'workflow', text, ...(phase === 'model_fallback' ? { fallback: true } : {}),
  })
}

async function runWorkflow<T>(path: string, onPhase: WorkflowProgress, timeout = 330000): Promise<T> {
  let result: T | undefined
  try {
    await apiEventStream(`${path}/stream`, {}, (value) => {
      const event = value as { type?: string; phase?: string; data?: T; status?: number; message?: string } | null
      if (event?.type === 'progress' && event.phase && Object.hasOwn(WORKFLOW_PHASE, event.phase)) {
        onPhase(WORKFLOW_PHASE[event.phase], event.phase)
      } else if (event?.type === 'result') {
        result = event.data
      } else if (event?.type === 'error') {
        throw new ApiError(event.message ?? 'The workflow failed.', event.status ?? 502)
      }
    }, timeout, true)
  } catch (error) {
    if (error instanceof ApiError && error.status !== 200) throw error
    if (result !== undefined) return result
    throw new ApiError('The live connection ended. Reload the project to check whether the workflow finished before retrying.', 408)
  }
  if (result === undefined) {
    throw new ApiError('The live connection ended. Reload the project to check whether the workflow finished before retrying.', 408)
  }
  return result
}
// ---- backend shapes -------------------------------------------------------------------------

interface StageDto { stage: string; status: string; completionNote: string | null }
interface ProjectDto {
  id: string; title: string; originalIdea: string; domain: string | null; currentStage: string
  paperCount: number; gapCount: number; stages: StageDto[]; updatedAt: string
  automaticSearchRequested?: boolean
}
interface PaperDto {
  id: string; title: string; doi: string | null; abstractText: string | null; publicationYear: number | null
  publicationVenue: string | null; sourceUrl: string | null; citationCount: number | null
  evidenceLevel: string | null; authors: string[]
}
interface EvidenceDto {
  id: string; field: string; text: string; location: string | null; type: string
  verificationStatus: string; paperId: string; sourceUrl?: string | null; sectionUrl?: string | null
}
interface FieldDto { value: string; reported: boolean; evidence: EvidenceDto[] }
interface AnalysisDto { createdAt: string; fields: Record<string, FieldDto>; analysisScope?: PaperAnalysis['scope'] }
interface PaperDetailDto {
  paper: PaperDto; relevanceStatus: string; readingStatus: string; userNote: string | null; analysis: AnalysisDto | null
}
interface MatrixDto { rows: { paper: { id: string }; rank: PaperRank | null }[]; comparison?: ProjectBundle['comparison'] | null }
type FullTextSource = 'semantic_scholar_pdf' | 'semantic_scholar_html' | 'openalex_pdf' | 'openalex_html'
  | 'arxiv_html' | 'arxiv_pdf' | 'paperswithcode_markdown' | 'abstract_only' | 'unavailable'
interface LeaderboardEvidence { entry: string; paperUrl: string; sourceUrl: string; relation?: 'evaluation' | 'reference' | null }
interface LeaderboardEntry {
  entry: string; sourceUrl: string
  evaluationPaperUrl?: string | null; referencePaperUrl?: string | null; paperFiltered: boolean
}
interface SearchDto {
  queryAttempts?: QueryAttempt[] | null
  id: string
  query?: string
  status?: string
  results: { paper: PaperDto; fullTextSource?: FullTextSource | null;
    pdfEvidence?: { excerpt: string; url: string; page: number | null } | null; pdfFailure?: string | null;
    leaderboardEvidence?: LeaderboardEvidence | null }[]
  benchmarkSota?: BenchmarkEvidence[] | null
  leaderboardEntries?: LeaderboardEntry[] | null
  benchmarkBaselines?: BenchmarkBaseline[] | null
}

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
    citationsKnown: p.citationCount != null,
    abstract: p.abstractText ?? '', level,
    selection: SELECTION[d.relevanceStatus] ?? 'candidate', readStatus: READ[d.readingStatus] ?? 'unread', tags: [], note: d.userNote ?? undefined, rank,
  }
}

export function toSearchPaper(paper: PaperDto): Paper {
  return toPaper({
    paper: { ...paper, evidenceLevel: paper.abstractText ? 'abstract_only' : 'metadata_only' },
    relevanceStatus: 'UNREVIEWED', readingStatus: 'UNREAD', userNote: null, analysis: null,
  })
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
  SUPPORTING_EVIDENCE: 'supporting', CONTRADICTING_EVIDENCE: 'counter',
}
const VERIFICATION: Record<string, Evidence['verification']> = {
  VERIFIED: 'verified', UNVERIFIED: 'unchecked', REJECTED: 'rejected', NEEDS_REVIEW: 'needs_review',
}

function toAnalysis(paperId: string, a: AnalysisDto, evidence: Evidence[]): PaperAnalysis {
  const cells = Object.fromEntries(
    ALL_KEYS.map((k) => [k, { value: null, origin: 'extracted' } as MatrixCell]),
  ) as Record<MatrixFieldKey, MatrixCell>
  for (const [name, f] of Object.entries(a.fields)) {
    const key = FIELD_KEYS[name]
    if (!key) continue
    cells[key] = { value: f.reported ? f.value : null, origin: 'extracted', evidenceId: f.evidence?.[0]?.id, evidenceIds: f.evidence?.map((item) => item.id) }
    for (const e of f.evidence ?? []) {
      evidence.push({
        id: e.id, paperId, quote: e.text, location: e.location ?? undefined, sourceUrl: e.sourceUrl ?? undefined,
        sectionUrl: e.sectionUrl ?? undefined,
        kind: EVIDENCE_KIND[e.type] ?? 'context', verification: VERIFICATION[e.verificationStatus] ?? 'unverifiable',
      })
    }
  }
  return { paperId, cells, extractedAt: a.createdAt, scope: a.analysisScope }
}

// ---- projects -------------------------------------------------------------------------------

export async function listProjects(): Promise<ProjectSummary[]> {
  if (demoEnabled()) return demo.listProjects()
  return (await apiRequest<ProjectDto[]>('GET', '/projects')).map(toSummary)
}

/** Retries once when the clarification session was busy with another request. */
async function retryBusy<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 409) throw e
    await new Promise((r) => setTimeout(r, 400))
    return call()
  }
}

/** Resolves to null when the project does not exist (or is not the user's). */
export async function getProject(id: string): Promise<ProjectBundle | null> {
  if (demoEnabled()) return demo.getProject(id)
  let project: ProjectDto
  let details: PaperDetailDto[]
  let matrix: MatrixDto | null
  const loadErrors: NonNullable<ProjectBundle['loadErrors']> = {}
  try {
    ;[project, details, matrix] = await Promise.all([
      apiRequest<ProjectDto>('GET', `/projects/${id}`),
      apiRequest<PaperDetailDto[]>('GET', `/projects/${id}/papers`),
      // Ranking is a nicety: the project still opens without it.
      apiRequest<MatrixDto>('GET', `/projects/${id}/matrix`).catch(() => { loadErrors.matrix = true; return null }),
    ])
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null
    throw e
  }
  // Optional parts: a failing one must not stop the project from opening.
  const [gapDtos, directionDtos, historyPage, journey, searches] = await Promise.all([
    apiRequest<GapDto[]>('GET', `/projects/${id}/gaps`).catch((e: unknown) => {
      loadErrors.gaps = true
      if (e instanceof ApiError) loadErrors.gapsReason = `${e.message} (HTTP ${e.status})`
      return [] as GapDto[]
    }),
    apiRequest<DirectionDto[]>('GET', `/projects/${id}/directions`).catch(() => [] as DirectionDto[]),
    apiRequest<{ content: HistoryEventDto[] }>('GET', `/projects/${id}/history`).catch(() => null),
    apiRequest<JourneyDto>('GET', `/projects/${id}/journey`).catch(() => null),
    project.automaticSearchRequested ? listSearches(id).catch(() => undefined) : undefined,
  ])
  const reports = await Promise.all(gapDtos.map(async (g) => {
    try {
      return mapReport(await apiRequest<VerificationReportDto>('GET', `/projects/${id}/gaps/${g.id}/verification`))
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) loadErrors.verification = true
      return null
    }
  }))
  const verified = new Map(reports.flatMap((r) => r ? [[r.gap.id, r] as const] : []))
  const verifiedDirectionIds = new Set(reports.flatMap((r) => r?.directions.map((d) => d.id) ?? []))
  const savedSelections = new Map(directionDtos.map((d) => [d.id, DIRECTION_STATUS[d.selectionStatus]]))
  // A clarification session serves one request at a time (a second one gets 409 SESSION_BUSY), so ask in turn.
  const session = await apiRequest<ClarificationView>('GET', `/projects/${id}/clarification/session`).catch(() => null)
  const messages = await retryBusy(() => apiRequest<{ items: ClarificationMessageDto[] }>('GET', `/projects/${id}/clarification/messages`)).catch(() => null)

  const summary = toSummary(project)
  const ranks = new Map(matrix?.rows.flatMap((r) => (r.rank ? [[r.paper.id, r.rank] as const] : [])))
  const evidence: Evidence[] = []
  const analyses = details.flatMap((d) => (d.analysis ? [toAnalysis(d.paper.id, d.analysis, evidence)] : []))
  const items = messages?.items ?? []
  return {
    loadErrors,
    comparison: matrix?.comparison ?? undefined,
    automaticSearchRequested: project.automaticSearchRequested,
    automaticSearchCompleted: searches?.some(search => search.afterClarification && search.status === 'COMPLETED'),
    project: summary,
    profile: toProfile(session),
    profileMeta: toProfileMeta(session),
    clarification: toClarification(session),
    journey: journey ? toJourney(journey) : null,
    messages: items.map((m) => ({ ...toChatMessage(m), timestamp: m.timestamp, clarification: true })),
    papers: details.map((d) => toPaper(d, ranks.get(d.paper.id))), analyses, evidence,
    gaps: gapDtos.map((g) => {
      const base = toGap(g, evidence)
      const report = verified.get(g.id)?.gap
      const checkedIds = new Set(report?.links.map(({ evidenceId }) => evidenceId))
      const links = [...base.links.filter(({ evidenceId }) => !checkedIds.has(evidenceId)), ...(report?.links ?? [])]
      return { ...base, ...report, links, status: base.status, type: base.type, claimOrigin: base.claimOrigin,
        verificationBrief: base.verificationBrief, checks: base.checks, updatedAt: base.updatedAt }
    }),
    directions: [
      ...reports.flatMap((r) => r?.directions ?? []).map((d) => ({
        ...d, selection: savedSelections.get(d.id) ?? d.selection,
      })),
      ...directionDtos.filter((d) => !verifiedDirectionIds.has(d.id)).map((d, i) => toDirection(d, i + 1)),
    ],
    history: (historyPage?.content ?? []).map(toHistory),
    searchScope: { sources: [], queries: [], ranAt: summary.updatedAt, totalRetrieved: details.length },
  }
}

/** Load all history pages for the expanded activity list. */
export async function listProjectHistory(id: string) {
  if (demoEnabled()) return (await demo.getProject(id))?.history ?? []
  const events: HistoryEventDto[] = []
  let page = 0
  let last = false
  while (!last) {
    const result = await apiRequest<{ content: HistoryEventDto[]; last: boolean }>('GET', `/projects/${id}/history?page=${page}&size=20`)
    events.push(...result.content)
    last = result.last || result.content.length === 0
    page++
  }
  return events.map(toHistory)
}

/** Starts a project from a one-line idea and opens its clarifying conversation with that idea as the first turn. */
export async function createProject(
  input: string | { title: string; originalIdea: string; domain?: string },
  deferClarification = false,
): Promise<ProjectSummary> {
  const text = (typeof input === 'string' ? input : input.originalIdea).trim()
  if (demoEnabled()) return demo.createProject(text)
  const body = typeof input === 'string'
    ? { title: text.length > 60 ? `${text.slice(0, 57)}…` : text, originalIdea: text, customTitle: false }
    : { ...input, originalIdea: text, customTitle: true }
  const created = await apiRequest<ProjectDto>('POST', '/projects', body)
  // The project exists either way; if the clarification service is down the user can still continue without it.
  if (!deferClarification) {
    try { await clarify(created.id, text) } catch { /* surfaced later when the user writes in the chat */ }
  }
  return toSummary(created)
}

export async function patchPaper(projectId: string, paperId: string, patch: Partial<Pick<Paper, 'selection' | 'readStatus'>>) {
  if (demoEnabled()) return demo.patchPaper(projectId, paperId, patch)
  await apiRequest('PATCH', `/projects/${projectId}/papers/${paperId}`, {
    relevanceStatus: patch.selection && SELECTION_OUT[patch.selection],
    readingStatus: patch.readStatus && READ_OUT[patch.readStatus],
  })
}

/** The user's verdict on a gap; reviewing at least one gap lets the "Validate" stage finish. */
export async function reviewGap(projectId: string, gapId: string, verdict: keyof typeof GAP_VERDICT): Promise<void> {
  if (demoEnabled()) return demo.reviewGap(projectId, gapId, verdict)
  await apiRequest('PATCH', `/projects/${projectId}/gaps/${gapId}/review`, { verificationStatus: GAP_VERDICT[verdict] })
}

/** Choosing a direction un-chooses the previous one on the server; callers should reload afterwards. */
export async function selectDirection(projectId: string, directionId: string, selection: Direction['selection']): Promise<void> {
  if (demoEnabled()) return demo.selectDirection(projectId, directionId, selection)
  await apiRequest('PATCH', `/projects/${projectId}/directions/${directionId}/select`, { selectionStatus: DIRECTION_OUT[selection] })
}

// ---- clarification (M2) ---------------------------------------------------------------------

/** Sent as a chat message, so it is shown in the user's bubble; the AI also still accepts the older Vietnamese wording. */
export const regenerateKeywordsRequest = 'Regenerate search keywords'
/** The wording saved in older chats; still routed to clarification if it is sent again. */
const LEGACY_REGENERATE_KEYWORDS_REQUEST = 'Tạo lại từ khóa tìm kiếm'

/** Sends one user message to the clarifying agent, opening the project's session first when it does not exist. */
async function clarify(projectId: string, text: string, update?: UpdateAgent,
  { expectedRevision, initialIdea }: { expectedRevision?: number; initialIdea?: boolean } = {}): Promise<ClarificationView> {
  const base = `/projects/${projectId}/clarification`
  let clientTurnId: string | undefined = globalThis.crypto?.randomUUID?.()
  if (initialIdea && clientTurnId) {
    try {
      const key = `seapp.initial-turn.${projectId}`
      clientTurnId = sessionStorage.getItem(key) ?? clientTurnId
      sessionStorage.setItem(key, clientTurnId)
    } catch { /* The current request still has an id when storage is unavailable. */ }
  }
  const turn = () => update
    ? clarificationEvents(`${base}/turns`, { text, clientTurnId, expectedRevision }, update)
    : apiRequest<ClarificationView>('POST', `${base}/turns`, { text, clientTurnId, expectedRevision })
  const submit = async () => {
    try {
      return await turn()
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error
      update?.({ type: 'status', scope: 'clarification', text: 'Preparing the clarification session…' })
      await apiRequest('POST', `${base}/session`)
      return turn()
    }
  }
  try {
    return await submit()
  } catch (error) {
    if (update) throw error // The turn may have committed after a disconnect; refresh rather than resending.
    if (!clientTurnId || !(error instanceof ApiError) ||
      (error.status !== 0 && !/\b(?:LLM_TIMEOUT|UPSTREAM_UNAVAILABLE):/.test(error.message))) throw error

    const session = await retryBusy(() => apiRequest<ClarificationView>('GET', `${base}/session`)).catch(() => null)
    if (session?.pendingTurn?.clientTurnId !== clientTurnId) throw error
    return retryClarification(projectId, clientTurnId, session.revision)
  }
}

async function clarificationEvents(path: string, body: object, update: UpdateAgent): Promise<ClarificationView> {
  let view: ClarificationView | undefined
  await apiEventStream(`${path}/stream`, body, (raw) => {
    const event = raw as { type?: string; phase?: string; text?: string; delta?: string; view?: ClarificationView; status?: number; code?: string; message?: string } | null
    if (event?.type === 'status' && typeof event.text === 'string') update({
      type: 'status', scope: 'clarification', text: event.text,
      ...(event.phase === 'model_fallback' ? { fallback: true } : {}),
    })
    if (event?.type === 'text' && typeof event.delta === 'string') update({ type: 'text', delta: event.delta })
    if (event?.type === 'reset') update({ type: 'reset' })
    if (event?.type === 'done') view = event.view
    if (event?.type === 'error') {
      const message = event.message || 'The clarification turn was interrupted.'
      throw new ApiError(event.code ? `${event.code}: ${message}` : message, event.status ?? 502)
    }
  }, 330000).catch((error) => {
    update({ type: 'reset' })
    if (error instanceof ApiError) throw error
    throw new ApiError('The reply stream was interrupted. Check the turn you just sent before trying again.', 0)
  })
  if (!view) {
    update({ type: 'reset' })
    throw new ApiError('No final result was received. Check the turn you just sent before trying again.', 0)
  }
  return view
}

export function retryClarification(projectId: string, clientTurnId: string, expectedRevision?: number, update?: UpdateAgent): Promise<ClarificationView> {
  const path = `/projects/${projectId}/clarification/retry`
  const body = { clientTurnId, expectedRevision }
  return update ? clarificationEvents(path, body, update) : apiRequest('POST', path, body)
}

export async function cancelClarification(projectId: string): Promise<void> {
  await apiRequest('POST', `/projects/${projectId}/clarification/actions`, { action: 'cancel' })
  try { sessionStorage.removeItem(`seapp.initial-turn.${projectId}`) } catch { /* Storage may be unavailable. */ }
}

// ---- agent actions --------------------------------------------------------------------------

/** Searches literature and reports the number actually linked, not merely attempted. */
async function findPapers(bundle: ProjectBundle, update?: UpdateAgent, timeout?: number) {
  const id = bundle.project.id
  // The confirmed profile's own search query is better than the raw idea; fall back to the idea when there is none
  let query = bundle.clarification?.searchQuery?.trim() || bundle.project.originalIdea
  const byProfile = bundle.profileMeta?.searchReady
  update?.({ type: 'status', scope: 'workflow', text: 'Searching Semantic Scholar for papers…' })
  const path = `/projects/${id}/literature-searches`
  let res = byProfile && update
    ? await runWorkflow<SearchDto>(path, workflowProgress(update), timeout)
    : await apiRequest<SearchDto>('POST', path, byProfile ? {} : { query }, timeout)
  // A confirmed scope may differ from the original idea after the user edits the brief.
  if (res.results.length === 0 && !byProfile && query !== bundle.project.originalIdea) {
    update?.({ type: 'status', scope: 'workflow', text: 'Retrying Semantic Scholar with the original idea…' })
    query = bundle.project.originalIdea
    res = await apiRequest<SearchDto>('POST', `/projects/${id}/literature-searches`, { query })
  }
  update?.({ type: 'status', scope: 'workflow', text: res.results.length
    ? `Semantic Scholar returned ${res.results.length} ${res.results.length === 1 ? 'paper' : 'papers'}. Adding candidates…`
    : 'No papers made the ranked list. You can check the pre-filter results in the Papers tab.' })
  return { ...await linkCandidates(bundle, res.results.map((r) => r.paper.id)),
    retrieved: res.results.length, query: res.query ?? query, id: res.id }
}

async function linkCandidates(bundle: ProjectBundle, ids: string[]): Promise<{ added: number; failed: number }> {
  const known = new Set(bundle.papers.map((p) => p.id))
  const fresh = [...new Set(ids)].filter((pid) => !known.has(pid))
  const id = bundle.project.id
  const linked = await Promise.allSettled(fresh.map((pid) => apiRequest<{ newlyLinked?: boolean }>('POST', `/projects/${id}/papers/${pid}`)))
  const added = linked.filter((r) => r.status === 'fulfilled' && r.value?.newlyLinked !== false).length
  return { added, failed: linked.filter((r) => r.status === 'rejected').length }
}

export function analyzePaper(projectId: string, paperId: string, onPhase?: WorkflowProgress): Promise<AnalysisDto> {
  const path = `/projects/${projectId}/papers/${paperId}/analyze`
  return onPhase ? runWorkflow(path, onPhase) : apiRequest('POST', path)
}

/** Reads each saved analysis over one stream while the backend runs the batch in parallel. */
async function analysePapers(bundle: ProjectBundle, update?: UpdateAgent): Promise<{ done: number; failed: string[]; skipped: boolean }> {
  const analysed = new Set(bundle.analyses.map((a) => a.paperId))
  const todo = bundle.papers.filter((p) => p.selection === 'selected' && !analysed.has(p.id))
  if (todo.length === 0) return { done: 0, failed: [], skipped: true }
  const projectId = bundle.project.id
  let done = 0
  const failed: string[] = []
  update?.({ type: 'status', scope: 'workflow', text: 'Analysing included papers…' })
  const fail = (paperId: string, message: string) => {
    failed.push(message)
    update?.({ type: 'paper-analysis-status', projectId, paperId, text: message, failed: true })
  }
  for (let offset = 0; offset < todo.length; offset += MAX_COMPARISON_PAPERS) {
    const paperIds = todo.slice(offset, offset + MAX_COMPARISON_PAPERS).map((paper) => paper.id)
    const pending = new Set(paperIds)
    for (const paperId of paperIds) update?.({ type: 'paper-analysis-status', projectId, paperId, text: 'Analysing paper…', start: true })
    let interrupted = 'The live connection ended. Reload the project to check whether the analysis finished before retrying.'
    try {
      await apiEventStream(`/projects/${projectId}/paper-analyses/stream`, { paperIds }, (value) => {
        const event = value as { type?: string; paperId?: string; phase?: string; data?: AnalysisDto; status?: number; message?: string } | null
        if (!event) return
        const { paperId } = event
        if (event.type === 'error' && !paperId) {
          throw new ApiError(event.message ?? 'The analysis batch failed.', event.status ?? 502)
        }
        if (!paperId || !pending.has(paperId)) return
        if (event.type === 'progress' && event.phase && Object.hasOwn(WORKFLOW_PHASE, event.phase)) {
          update?.({ type: 'paper-analysis-status', projectId, paperId, text: WORKFLOW_PHASE[event.phase],
            ...(event.phase === 'model_fallback' ? { fallback: true } : {}) })
        } else if (event.type === 'result' && event.data) {
          if (update) {
            const evidence: Evidence[] = []
            const analysis = toAnalysis(paperId, event.data, evidence)
            update({ type: 'paper-analysis-saved', projectId, analysis, evidence })
          }
          pending.delete(paperId)
          done++
        } else if (event.type === 'error') {
          pending.delete(paperId)
          fail(paperId, describeError(new ApiError(event.message ?? 'The analysis failed.', event.status ?? 502)))
        }
      }, 330000, true)
    } catch (error) {
      if (error instanceof ApiError && error.status !== 200) interrupted = describeError(error)
    }
    for (const paperId of pending) fail(paperId, interrupted)
  }
  return { done, failed, skipped: false }
}

export function describeError(e: unknown): string {
  if (!(e instanceof ApiError)) return 'This step could not be completed. Reload the project to check the result.'
  // The gap engine runs at most a couple of requests at once: say what to do instead of showing the raw code.
  if (/GAP_ENGINE_BUSY/.test(e.message)) return 'The AI is already working on another gap search. Please wait a few minutes until it finishes, then try again; there is no need to resend the request.'
  if (e.status === 0) return 'Could not reach the server. Check your connection and reload the project before sending the request again.'
  if (e.status === 408) return e.message
  if (/\bGAP_AI_INVALID_OUTPUT\b/.test(e.message)) {
    return 'Gap search stopped because the AI response did not pass validation. No new gaps were saved. (GAP_AI_INVALID_OUTPUT)'
  }
  if (/\bGAP_AI_TIMEOUT\b/.test(e.message)) {
    return 'Gap search reached its time limit. No new gaps were saved. (GAP_AI_TIMEOUT)'
  }
  if (e.message === 'Gap verification returned invalid structured output; retry is available') {
    return 'Gap verification stopped because the AI response did not pass validation. No new report was saved.'
  }
  if (e.message === 'Gap verification deadline exceeded; retry is available') {
    return 'Gap verification reached its time limit. No new report was saved.'
  }
  if (/\bLLM_ERROR\b/.test(e.message)) {
    return 'The AI could not complete this clarification turn. Try the turn again or cancel it. (LLM_ERROR)'
  }
  if (e.status === 429) return 'Too many requests. Wait a moment before trying again.'
  if (e.status === 503) return `The service is temporarily unavailable. ${e.message}`
  if (e.status === 504) return `The service reached its time limit. ${e.message}`
  if (e.status === 502 && !e.message.trim()) return 'The service could not complete this step.'
  return e.message
}

/** Exact labels used by buttons and saved suggestions. */
const COMMAND_INTENT: Record<string, Intent> = {
  'find papers': 'papers', 'compare methods': 'compare',
  'show research gaps': 'gaps', 'suggest directions': 'directions',
  'tìm bài báo': 'papers', 'so sánh bài báo': 'compare', 'tìm khoảng trống nghiên cứu': 'gaps', 'gợi ý hướng nghiên cứu': 'directions',
}
const COMMANDS = new Set(Object.keys(COMMAND_INTENT))

export type Intent = 'papers' | 'compare' | 'gaps' | 'directions' | 'help'

async function searchReply(bundle: ProjectBundle, update?: UpdateAgent): Promise<AgentReply> {
  const { added, failed, retrieved, query } = await findPapers(bundle, update)
  const note = failed ? ` ${failed} ${failed === 1 ? 'paper' : 'papers'} could not be added to the project.` : ''
  const text = `Semantic Scholar returned ${retrieved} ${retrieved === 1 ? 'paper' : 'papers'} for “${query}”. ${added} new ${added === 1 ? 'paper was' : 'papers were'} added to the project.${note}`
  return { message: { id: `a${Date.now()}`, role: 'agent', text }, tab: 'papers', reload: true }
}

export async function askAgent(bundle: ProjectBundle, text: string, requestedGapId?: string, update?: UpdateAgent, initialIdea = false): Promise<AgentReply> {
  if (initialIdea && !demoEnabled()) return clarificationReply(bundle.project.id, text, update, { initialIdea })
  return executeAgent(bundle, text, requestedGapId, update)

}

async function clarificationReply(projectId: string, text: string, update?: UpdateAgent,
  options: { expectedRevision?: number; initialIdea?: boolean } = {}): Promise<AgentReply> {
  update?.({ type: 'status', scope: 'clarification', text: options.initialIdea
    ? 'Preparing the clarification session…' : 'Sending your clarification reply…' })
  try {
    const view = await clarify(projectId, text, update, options)
    return { message: { ...replyFromView(view, `a${Date.now()}`), clarification: true }, reload: true }
  } catch (error) {
    if (options.initialIdea) throw error
    return { message: { id: `a${Date.now()}`, role: 'agent', text: describeError(error), clarification: true }, reload: true }
  }
}

async function executeAgent(bundle: ProjectBundle, text: string, requestedGapId?: string, update?: UpdateAgent): Promise<AgentReply> {
  const t = text.toLowerCase().trim()
  const reply = (body: string, tab?: ResultsTab, options?: string[], reload?: boolean): AgentReply =>
    ({ message: { id: `a${Date.now()}`, role: 'agent', text: body, options }, tab, reload })

  const clarifying = isClarifying(bundle)
  const confirmsProfile = (clarifying || !!bundle.profileMeta) && /^xác nhận\s*[.!]*$/.test(t.replace(/\s+/g, ' '))
  const intent = requestedGapId ? 'gaps' : COMMAND_INTENT[t] ?? 'help'
  if (demoEnabled()) {
    if (requestedGapId) return reply('Sample data: open a real project to verify gaps.', 'gaps')
    const r = await demo.askAgent(bundle, COMMANDS.has(t) || !clarifying ? intent : 'help', clarifying && !COMMANDS.has(t))
    return { message: { ...r.message, clarification: clarifying && !COMMANDS.has(t) }, tab: r.tab as ResultsTab | undefined, reload: r.reload }
  }
  const regenerateKeywords = t === regenerateKeywordsRequest.toLowerCase() || t === LEGACY_REGENERATE_KEYWORDS_REQUEST.toLowerCase()
  if ((clarifying || confirmsProfile || regenerateKeywords) && !COMMANDS.has(t) && !requestedGapId) {
    return clarificationReply(bundle.project.id, regenerateKeywords ? LEGACY_REGENERATE_KEYWORDS_REQUEST : text,
      update, { expectedRevision: confirmsProfile ? bundle.clarification?.revision : undefined })
  }

  if (intent === 'papers') {
    try {
      return await searchReply(bundle, update)
    } catch (error) {
      if (update) return reply(describeError(error), undefined, undefined, true)
      return reply('The literature search did not succeed. Please try again in a few minutes.')
    }
  }
  if (intent === 'compare') {
    const included = bundle.papers.filter((paper) => paper.selection === 'selected')
    const hasAnalyzed = included.some((paper) => bundle.analyses.some((analysis) => analysis.paperId === paper.id))
    const r = await analysePapers(bundle, update)
    let summaryNote = ''
    if (r.done > 0 || hasAnalyzed) {
      const path = `/projects/${bundle.project.id}/matrix/key-findings`
      try {
        if (update) {
          update({ type: 'status', scope: 'workflow', text: 'Preparing Key findings…' })
          await runWorkflow(path, workflowProgress(update))
        } else {
          await apiRequest('POST', path)
        }
      } catch (error) {
        summaryNote = ` The comparison summary could not be updated. ${describeError(error)}`
      }
    }
    if (r.skipped) {
      return hasAnalyzed
        ? reply(`The analysed papers are shown side by side in the comparison table.${summaryNote}`, 'matrix', undefined, true)
        : reply('Include the papers you want to compare first.', 'papers', ['Find papers'])
    }
    const note = r.failed.length ? ` ${r.failed.length} ${r.failed.length === 1 ? 'paper' : 'papers'} could not be analysed (${r.failed[0]}).` : ''
    return reply(
      r.done > 0
        ? `Analysed ${r.done} ${r.done === 1 ? 'paper' : 'papers'}.${note}${summaryNote}`
        : `The papers could not be analysed.${note}${summaryNote}`,
      'matrix', undefined, true,
    )
  }
  if (requestedGapId) {
    try {
      update?.({ type: 'status', scope: 'workflow', text: 'Checking the selected gap…' })
      const gaps = await apiRequest<Pick<GapDto, 'id'>[]>('GET', `/projects/${bundle.project.id}/gaps`)
      if (!gaps.some((g) => g.id === requestedGapId)) {
        return reply('This gap is no longer available. Reload the project and choose another gap.', 'gaps', undefined, true)
      }
      const res = await verifyGap(bundle.project.id, requestedGapId, update)
      const proposals = res.directions.filter((direction) =>
        direction.source === 'verification' && !direction.unverifiedDraft && direction.selection === 'proposed').length
      const hasDrafts = res.directions.some((d) => d.unverifiedDraft || (res.paperCount === 0 && d.source !== 'verification'))
      const extra = proposals
        ? ` ${proposals} research ${proposals === 1 ? 'direction was' : 'directions were'} proposed.`
        : hasDrafts
          ? ' Unverified direction drafts are available in Directions.'
          : ' No research directions were proposed from this result.'
      const status = { candidate: 'not verified yet', needs_verification: 'needs more verification', evidence_supported: 'supported by evidence', refuted: 'not supported by evidence' }[res.gap.status]
      const summary = res.paperCount === 0
        ? `No papers were found to verify “${res.gap.title}”: ${status}.`
        : `Checked “${res.gap.title}” against ${res.paperCount} ${res.paperCount === 1 ? 'paper' : 'papers'}: ${status}.`
      return reply(
        `${summary}${extra}`,
        'gaps', undefined, true)
    } catch (e) {
      if (e instanceof ApiError && e.status === 408) return reply(e.message, 'gaps', undefined, true)
      return reply(describeError(e))
    }
  }
  if (intent === 'gaps') {
    if (bundle.analyses.length === 0) {
      return reply('Research gaps need compared papers first. Compare your included papers now:', undefined, ['Compare methods'])
    }
    try {
      update?.({ type: 'status', scope: 'workflow', text: 'Cross-checking the analysed papers for gaps…' })
      const path = `/projects/${bundle.project.id}/gaps/generate`
      const gaps = update
        ? await runWorkflow<unknown[]>(path, workflowProgress(update))
        : await apiRequest<unknown[]>('POST', path, {})
      return reply(
        gaps.length > 0
          ? `Found ${gaps.length} potential research ${gaps.length === 1 ? 'gap' : 'gaps'}. These are proposals, not confirmed findings: check the supporting quotes for each gap.`
          : 'No well-supported gaps were found in the analysed papers. You can add more literature or include different papers.',
        'gaps', undefined, true,
      )
    } catch (e) {
      return reply(describeError(e))
    }
  }
  if (intent === 'directions') {
    if (bundle.directions.length > 0) return reply('Here are the research directions based on your gaps.', 'directions')
    return bundle.gaps.length
      ? reply('No research directions have been proposed for these gaps yet.')
      : reply('Research directions are proposed from research gaps. Find gaps first:', undefined, ['Show research gaps'])
  }
  return reply(
    'Use the Papers, Compare, Gaps or Directions tab for the next step.',
    undefined, ['Find papers', 'Compare methods', 'Show research gaps', 'Suggest directions'],
  )
}

// ---- journey, profile, evidence, papers, project -------------------------------------------

/** Marks a journey step done; the server refuses when its real conditions are not met (400 with the reason). */
export async function advanceStage(projectId: string, stage: StageId, completionNote?: string) {
  if (demoEnabled()) return demo.advanceStage(projectId, stage)
  const journey = await apiRequest<JourneyDto>('POST', `/projects/${projectId}/journey/advance`, { stage: JOURNEY_STAGE_OUT[stage], completionNote })
  return toJourney(journey)
}

/** Profile actions go through the clarification gateway, which supplies the current revision. */
export async function setProfileField(projectId: string, field: string, value: string | string[]): Promise<void> {
  if (demoEnabled()) return demo.setProfileField(projectId, field, value)
  await apiRequest('POST', `/projects/${projectId}/clarification/actions`, { action: 'set', field, value })
}
export async function resolveProfileIssue(projectId: string, issueId: string, issueFingerprint: string, reason: string): Promise<void> {
  await apiRequest('POST', `/projects/${projectId}/clarification/actions`, { action: 'resolve', issueId, issueFingerprint, reason })
}
export async function reviewProfile(projectId: string, profileVersion: number): Promise<void> {
  if (demoEnabled()) return demo.reviewProfile(projectId)
  await apiRequest('POST', `/projects/${projectId}/clarification/actions`, { action: 'review', profileVersion })
}
/** Confirms the profile version displayed in Clarify. */
export async function confirmProfile(projectId: string, profileVersion: number, findPapers = false): Promise<void> {
  if (demoEnabled()) return demo.confirmProfile(projectId, findPapers)
  await apiRequest('POST', `/projects/${projectId}/clarification/actions`, { action: 'confirm', profileVersion,
    ...(findPapers ? { findPapers: true } : {}) })
}

export async function searchAfterClarification(bundle: ProjectBundle, update: UpdateAgent) {
  update({ type: 'status', scope: 'workflow', text: 'Searching for papers using the confirmed profile…' })
  if (demoEnabled()) return demo.searchAfterClarification(bundle)
  if (bundle.automaticSearchRequested && !bundle.automaticSearchCompleted) {
    return runWorkflow<Pick<SearchDto, 'id' | 'query'>>(
      `/projects/${bundle.project.id}/literature-searches/automatic`, workflowProgress(update), 450000,
    )
  }
  // An initial search cannot be reused for a new search after confirmation.
  return findPapers(bundle, update, 450000)
}

const VERIFY_OUT = { verified: 'VERIFIED', rejected: 'REJECTED', unchecked: 'UNVERIFIED' } as const
export async function verifyEvidence(projectId: string, evidenceId: string, status: keyof typeof VERIFY_OUT): Promise<void> {
  if (demoEnabled()) return demo.verifyEvidence(projectId, evidenceId, status)
  await apiRequest('PATCH', `/projects/${projectId}/evidence/${evidenceId}/verify`, { status: VERIFY_OUT[status] })
}

export async function saveNote(projectId: string, paperId: string, note: string): Promise<void> {
  if (demoEnabled()) return demo.saveNote(projectId, paperId, note)
  await apiRequest('PATCH', `/projects/${projectId}/papers/${paperId}`, { userNote: note })
}
export async function removePaper(projectId: string, paperId: string): Promise<void> {
  if (demoEnabled()) return demo.removePaper(projectId, paperId)
  await apiRequest('DELETE', `/projects/${projectId}/papers/${paperId}`)
}

export async function renameProject(projectId: string, title: string): Promise<void> {
  if (demoEnabled()) return demo.renameProject(projectId, title)
  await apiRequest('PUT', `/projects/${projectId}`, { title })
}
export async function deleteProject(projectId: string): Promise<void> {
  if (demoEnabled()) return demo.deleteProject(projectId)
  await apiRequest('DELETE', `/projects/${projectId}`)
}

// ---- gap verification (M6) ------------------------------------------------------------------
// Reachable through the chat: "gap" lists recorded gaps, "verify" checks one against
// counter-evidence and drafts directions. Saved reports are reloaded from the API.

interface GapSummaryDto { id: string; title: string; description: string; gapType: string; verificationStatus: string; createdAt: string }
interface AssessmentDto { value: number | null; rationale: string }
interface ReportPaperDto { provider: string; externalId: string | null; title: string; year: number | null; venue: string | null; doi: string | null; url: string | null; stance: string; claim: string; quote: string | null; confidence: number | null; evidenceId: string | null; pdfPage?: number | null; location?: string | null; sectionUrl?: string | null }
interface DirectionReportDto { id: string; title: string; researchQuestion: string; rationale: string; method: string; resources: string[]; contribution: string; uncertainties: string[]; novelty: number | null; noveltyRationale: string; feasibility: number | null; feasibilityRationale: string; impact: number | null; impactRationale: string; selection: string; verificationProposal?: boolean; unverifiedDraft?: boolean; citationAnchors?: Direction['citationAnchors'] }
interface VerificationReportDto {
  snapshotId?: string; gapId: string; gapTitle: string; gapDescription: string; gapType?: string; status: string; reasoningSummary: string; knownLimitations: string[]
  insufficientEvidence: boolean; novelty: AssessmentDto | null; feasibility: AssessmentDto | null; impact: AssessmentDto | null
  papers: ReportPaperDto[]; directions: DirectionReportDto[]
  citationAnchors?: NonNullable<Gap['verification']>['citationAnchors']
}
interface SelectDirectionResponse { selection: string }


function toGapListItem(g: GapSummaryDto): Gap {
  return {
    id: g.id, title: g.title, description: g.description, type: toGapType(g.gapType),
    status: GAP_STATUS[g.verificationStatus] ?? 'candidate', reasoning: '', links: [], relatedPaperIds: [],
    checks: [], counterSearches: [], knownLimitations: [], questions: [],
    iterations: { used: 0, max: 1 }, updatedAt: g.createdAt,
  }
}

function mapReport(r: VerificationReportDto): { gap: Gap; directions: Direction[]; paperCount: number } {
  const gap: Gap = {
    id: r.gapId, title: r.gapTitle, description: r.gapDescription,
    type: toGapType(r.gapType), status: GAP_STATUS[r.status] ?? 'needs_verification',
    reasoning: r.reasoningSummary,
    links: r.papers.filter((p) => p.evidenceId).map((p) => ({
      evidenceId: p.evidenceId!, relation: p.stance === 'CONTRADICTING' ? 'contradicting' : p.stance === 'SUPPORTING' ? 'supporting' : 'contextual',
      explanation: p.claim, claimKind: 'system_inference' as const,
    })),
    relatedPaperIds: [], checks: [], counterSearches: [],
    knownLimitations: r.knownLimitations.filter(Boolean), questions: r.directions.map((d) => d.researchQuestion).filter(Boolean),
    iterations: { used: 1, max: 1 }, stopReason: r.insufficientEvidence ? 'insufficient evidence' : undefined,
    updatedAt: new Date().toISOString(),
    verification: { status: r.status, insufficientEvidence: r.insufficientEvidence, novelty: r.novelty,
       feasibility: r.feasibility, impact: r.impact, papers: r.papers, citationAnchors: r.citationAnchors },
  }
  const directions: Direction[] = r.directions.map((d, i) => ({
    id: d.id, gapId: r.gapId, rank: i + 1, title: d.title.replace(/^\s*\d+[.)]\s+/, ''), problemStatement: d.rationale,
    researchQuestion: d.researchQuestion, rationale: d.rationale, method: d.method,
    resources: d.resources, contribution: d.contribution, counterEvidence: [], uncertainties: d.uncertainties, citationAnchors: d.citationAnchors,
    novelty: { value: d.novelty, rationale: d.noveltyRationale },
    feasibility: { value: d.feasibility, rationale: d.feasibilityRationale },
    impact: { value: d.impact, rationale: d.impactRationale },
    feasibilityFactors: [], selection: DIRECTION_STATUS[d.selection] ?? 'proposed',
    source: d.verificationProposal === false ? undefined : 'verification',
    unverifiedDraft: d.unverifiedDraft,
    assessed: d.verificationProposal === false ? false : undefined,
  }))
  return { gap, directions, paperCount: r.papers.length }
}

/** Reads the gaps recorded for the project (read-only; richer views belong to M5). */
/** Adds a paper the search did not find (typed in by the user). */
interface EvidenceStatsDto { totalCount: number }
interface EvidenceSummaryDto {
  id: string; paperId: string | null; evidenceText: string; sourceLocation: Record<string, unknown> | null
  evidenceType: string; verificationStatus: string
}
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const evidenceCache = new Map<string, { total: number; known: string; extras: Evidence[] }>()

/** One server quote in the app's shape. A quote about an outside paper (a literature check) carries its source in `sourceLocation`. */
function toExtraEvidence(e: EvidenceSummaryDto): Evidence {
  const loc = e.sourceLocation ?? {}
  const kind = EVIDENCE_KIND[e.evidenceType] ?? 'context'
  const verification = VERIFICATION[e.verificationStatus] ?? 'unverifiable'
  const sectionUrl = str(loc.sectionUrl)
  if (e.paperId) return { id: e.id, paperId: e.paperId, quote: e.evidenceText, location: str(loc.location), sourceUrl: str(loc.url), sectionUrl, kind, verification }
  const abstractOnly = loc.abstractOnly === true
  const provider = str(loc.provider) ?? 'External source'
  const quote = str(loc.quote) ?? ''
  const doi = str(loc.doi)
  return {
    id: e.id, paperId: '', kind, verification, quote,
    claim: str(loc.claim) ?? (quote ? undefined : str(e.evidenceText)),
    location: str(loc.location) ?? (quote ? `${provider} · ${abstractOnly ? 'abstract only' : 'quote from the source'}` : undefined),
    sectionUrl,
    external: {
      title: str(loc.title) ?? 'Untitled source', provider, year: typeof loc.year === 'number' ? loc.year : undefined,
      venue: str(loc.venue), doi, url: str(loc.url) ?? (doi ? `https://doi.org/${doi}` : undefined), abstractOnly,
    },
  }
}

/**
 * Quotes the server holds that the loaded analyses did not bring with them: mostly the sources found by a gap's
 * literature check. One small call (the count) per visit; the list is fetched only when something changed.
 */
export async function loadMissingEvidence(projectId: string, known: string[]): Promise<Evidence[]> {
  if (demoEnabled()) return []
  const stats = await apiRequest<EvidenceStatsDto>('GET', `/projects/${projectId}/evidence/stats`)
  if (!stats || stats.totalCount <= known.length) return []
  const key = known.join(',')
  const hit = evidenceCache.get(projectId)
  if (hit && hit.total === stats.totalCount && hit.known === key) return hit.extras
  const have = new Set(known)
  const extras: Evidence[] = []
  for (let page = 0; page < 10; page++) {
    const res = await apiRequest<{ content: EvidenceSummaryDto[]; last?: boolean }>('GET', `/projects/${projectId}/evidence?size=100&page=${page}`)
    for (const e of res?.content ?? []) if (!have.has(e.id)) extras.push(toExtraEvidence(e))
    if (res?.last !== false) break
  }
  evidenceCache.set(projectId, { total: stats.totalCount, known: key, extras })
  return extras
}

export interface ManualPaper { title: string; doi?: string; year?: number; venue?: string; url?: string; authors?: string[]; abstract?: string }
export async function addPaperManually(projectId: string, p: ManualPaper): Promise<void> {
  if (demoEnabled()) throw new Error('Adding a paper by hand is not available in sample mode.')
  await apiRequest('POST', `/projects/${projectId}/papers`, {
    title: p.title.trim(), doi: p.doi?.trim() || null, abstractText: p.abstract?.trim() || null, publicationYear: p.year ?? null,
    publicationVenue: p.venue?.trim() || null, sourceUrl: p.url?.trim() || null, sourceProvider: 'MANUAL', authors: p.authors ?? [],
  })
}


export interface BenchmarkObservation {
  paper_title: string
  source_url: string
  page: number | null
  model: string
  metric: string
  score: string
  unit: string
  protocol: string
}

export interface BenchmarkMeasurement extends BenchmarkObservation {
  split: string
  direction: string
  quote: string
  protocol_quote: string
}

export interface BenchmarkEvidence {
  benchmark: string
  status: string
  ranking_scope?: string
  partial?: boolean
  windows?: { start: string; end: string }[]
  results: BenchmarkMeasurement[]
  visual_observations?: BenchmarkObservation[]
}

export interface BenchmarkBaseline {
  benchmark: string
  task: string
  results: (BenchmarkObservation & {
    split: string | null
    table?: string | null
    quote: string
    protocol_source_urls?: string[] | null
  })[]
}

const paperPdfPath = (projectId: string) => `/projects/${projectId}/papers/pdf`

export function getPaperPdfFile(projectId: string, uploadId: string): Promise<Blob> {
  return apiBlob(`${paperPdfPath(projectId)}/${uploadId}/file`)
}

export interface StoredPaperPdf { uploadId: string; paperId: string; title: string }

export function uploadPaperPdf(projectId: string, file: File, title?: string, paperId?: string): Promise<StoredPaperPdf> {
  if (demoEnabled()) throw new Error('PDF uploads are available in your own projects.')
  const body = new FormData()
  body.set('file', file)
  if (title?.trim()) body.set('title', title.trim())
  if (paperId) body.set('paperId', paperId)
  return apiRequest('POST', paperPdfPath(projectId), body)
}

export function listPaperPdfs(projectId: string): Promise<StoredPaperPdf[]> {
  if (demoEnabled()) return Promise.resolve([])
  return apiRequest('GET', paperPdfPath(projectId))
}

export async function getSearchBenchmarkEvidence(searchId: string): Promise<BenchmarkEvidence[]> {
  const res = await apiRequest<SearchDto>('GET', `/literature-searches/${searchId}`)
  return res?.benchmarkSota ?? []
}

export interface QueryAttempt {
  index: number
  provider: string
  query: string
  status: 'results' | 'empty' | 'error' | 'cached'
  filters: Record<string, string | number>
}

export interface PastSearch { queryAttempts?: QueryAttempt[] | null; id: string; provider: string; query: string; status: string; resultCount: number; createdAt: string; error: string | null; benchmarkSearch?: boolean; benchmarks?: string[]; afterClarification?: boolean; pdfScreened?: boolean }
export interface BenchmarkSuggestions {
  suggestions: {
    id: string
    name: string
    originalPaperUrl: string
    reason?: string
    origin?: { title: string; url: string } | null
    paperQuery?: string
  }[]
  searched: boolean
}

export async function getBenchmarkSuggestions(projectId: string): Promise<BenchmarkSuggestions> {
  if (demoEnabled()) return { suggestions: [], searched: true }
  return apiRequest('GET', `/projects/${projectId}/benchmark-suggestions`)
}

export async function discoverBenchmarkSuggestions(projectId: string, onPhase?: WorkflowProgress): Promise<BenchmarkSuggestions> {
  if (demoEnabled()) return { suggestions: [], searched: true }
  const path = `/projects/${projectId}/benchmark-suggestions/discover`
  return onPhase ? runWorkflow(path, onPhase, 110_000) : apiRequest('POST', path, undefined, 110_000)
}

export async function searchOpenAlexPapers(projectId: string, query: string, benchmarkName?: string): Promise<Pick<SearchDto, 'id' | 'results'>> {
  if (demoEnabled()) throw new Error('OpenAlex search is available in your own projects.')
  const fromPublicationDate = benchmarkName
    ? new Date(Date.now() - 3 * 365 * 86_400_000).toISOString().slice(0, 10) : undefined
  const path = `/projects/${projectId}/literature-searches`
  const querySet = isQuerySet(query)
  const body = { query, benchmarkName, provider: querySet ? 'semanticscholar' : 'openalex', perPage: 20, fromPublicationDate }
  return querySet ? apiRequest('POST', path, body, 450000) : apiRequest('POST', path, body)
}

interface PastSearchDto extends Omit<PastSearch, 'error'> { errorMessage: string | null }
/** The literature searches run for this project, newest first. */
export async function listSearches(projectId: string): Promise<PastSearch[]> {
  if (demoEnabled()) return []
  const rows = await apiRequest<PastSearchDto[]>('GET', `/projects/${projectId}/literature-searches`)
  return (rows ?? []).map(({ errorMessage, ...r }) => ({ ...r, error: errorMessage }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export type PaperSearchView = 'RANKED' | 'VERIFIED' | 'SCREENED'
export async function getSearchStage(searchId: string, view: PaperSearchView) {
  const res = await apiRequest<SearchDto>('GET', `/literature-searches/${searchId}?view=${view}`)
  return {
    papers: res?.results.map(({ paper, fullTextSource, pdfEvidence, pdfFailure, leaderboardEvidence }) => ({
      ...paper, fullTextSource, pdfEvidence, pdfFailure, leaderboardEvidence,
    })) ?? [],
    status: res?.status,
    benchmarkBaselines: res?.benchmarkBaselines ?? undefined,
    leaderboardEntries: res?.leaderboardEntries ?? undefined,
  }
}

export async function linkSearchPaper(projectId: string, paperId: string): Promise<void> {
  await apiRequest('POST', `/projects/${projectId}/papers/${paperId}`)
}
export interface AgentStep { id: string; name: string; order: number; status: string; ms: number | null; error: string | null }
/** The steps one AI run went through. */
export async function getAgentSteps(projectId: string, runId: string): Promise<AgentStep[]> {
  if (demoEnabled()) return []
  const r = await apiRequest<{ steps: { id: string; stepName: string; stepOrder: number; status: string; executionTimeMs: number | null; errorMessage: string | null }[] }>('GET', `/projects/${projectId}/agent-runs/${runId}`)
  return (r?.steps ?? []).map((s) => ({ id: s.id, name: s.stepName, order: s.stepOrder, status: s.status, ms: s.executionTimeMs, error: s.errorMessage })).sort((a, b) => a.order - b.order)
}

export interface AgentRun {
  id: string; workflow: string; step: string | null; status: string
  iterations: number; maxIterations: number; startedAt: string | null; completedAt: string | null
  stopReason: string | null; error: string | null
}
interface AgentRunDto {
  id: string; workflowType: string; currentStep: string | null; status: string; iterationCount: number; maxIterations: number
  stopReason: string | null; errorSummary: string | null; startedAt: string | null; completedAt: string | null; createdAt: string
}

/** The AI's runs on this project, newest first. Not available in sample mode. */
export async function listAgentRuns(projectId: string): Promise<AgentRun[]> {
  if (demoEnabled()) return []
  const page = await apiRequest<{ content: AgentRunDto[] }>('GET', `/projects/${projectId}/agent-runs`)
  return (page?.content ?? []).map((r) => ({
    id: r.id, workflow: r.workflowType, step: r.currentStep, status: r.status, iterations: r.iterationCount, maxIterations: r.maxIterations,
    startedAt: r.startedAt ?? r.createdAt, completedAt: r.completedAt, stopReason: r.stopReason, error: r.errorSummary,
  }))
}

export async function listGaps(projectId: string): Promise<Gap[]> {
  const fresh = await apiRequest<GapSummaryDto[]>('GET', `/projects/${projectId}/gaps`)
  return fresh.map(toGapListItem)
}

/** Runs M6 for one gap. The server stores the report before this call returns. */
export async function verifyGap(projectId: string, gapId: string, update?: UpdateAgent): Promise<{ gap: Gap; directions: Direction[]; paperCount: number; snapshotId?: string }> {
  update?.({ type: 'status', scope: 'workflow', text: 'Finding sources and checking evidence for the gap…' })
  const path = `/projects/${projectId}/gaps/${gapId}/verification`
  const report = update
    ? await runWorkflow<VerificationReportDto>(path, workflowProgress(update))
    : await apiRequest<VerificationReportDto>('POST', path)
  return { ...mapReport(report), snapshotId: report.snapshotId }
}

/** Persists a direction choice through the M6 endpoint; callers handle failures. */
export async function persistDirection(projectId: string, directionId: string, selected: boolean) {
  await apiRequest<SelectDirectionResponse>('POST', `/projects/${projectId}/directions/${directionId}/selection`, { selected })
}
