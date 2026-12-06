/**
 * Data access for the UI. Everything goes to the backend (`/api/projects/**`): projects, papers, analyses,
 * literature search, the clarifying conversation (M2), gaps and directions (M5) and the journey history.
 * Research-report responses are stored as immutable message snapshots on the backend.
 */
import type {
  ChatMessage, Direction, Evidence, Gap, MatrixCell, MatrixFieldKey, Paper, PaperAnalysis, PaperRank, ProjectBundle, ProjectSummary,
  StageId, StageState, StageStatus,
} from '@/types'
import { ApiError, apiBlob, apiEventStream, apiRequest } from './http'
import { demo, demoEnabled } from './demo'
import { parseChatCommand } from '@/lib/chatCommands'
import {
  DIRECTION_OUT, GAP_STATUS, GAP_VERDICT, JOURNEY_STAGE_OUT, replyFromView, toChatMessage, toDirection, toGap, toHistory, toJourney, toProfile,
  toProfileMeta, toClarification, toGapType,
  type ClarificationMessageDto, type ClarificationView, type DirectionDto, type GapDto, type HistoryEventDto, type JourneyDto,
} from './mappers'

export type ResultsTab = 'overview' | 'profile' | 'papers' | 'matrix' | 'gaps' | 'directions' | 'evidence' | 'activity'
export interface CitationPaper {
  id: string; title: string; year: number | null; citationCount: number | null; publicationPeriod: string | null
}
export interface CitationNeighborhood {
  paperId: string; publicationPeriod: string | null; citations: CitationPaper[]; references: CitationPaper[]
}

export function getCitationNeighborhood(projectId: string, paperId: string, expand?: string) {
  const path = `/projects/${projectId}/papers/${paperId}/citation-graph`
  return apiRequest<CitationNeighborhood>('GET', expand ? `${path}?${new URLSearchParams({ expand })}` : path)
}

export interface AgentReply { message: ChatMessage; tab?: ResultsTab; reload?: boolean; report?: boolean; verification?: { verificationGapId: string; verificationSnapshotId?: string } }
export type AgentUpdate = { type: 'status'; text: string; scope?: 'clarification' } | { type: 'text'; delta: string } | { type: 'reset' }
type UpdateAgent = (update: AgentUpdate) => void
type LiveAgent = { question: string; update: UpdateAgent }
interface WorkspaceTurnDto { id: string; userText: string; text: string; section: 'papers' | 'matrix' | 'gaps' | 'directions'; createdAt: string; gapReferences?: ChatMessage['gapOptions'] | null; evidenceReferences?: ChatMessage['evidenceReferences'] | null }

function reportMessage(turn: WorkspaceTurnDto): ChatMessage {
  return { id: turn.id, role: 'agent', text: turn.text, resultTab: turn.section, timestamp: turn.createdAt,
    gapReferences: turn.gapReferences ?? undefined, evidenceReferences: turn.evidenceReferences ?? undefined,
    ...(turn.section === 'papers' && !turn.userText ? { automaticPaperReport: true } : {}) }
}

function chatTimestamp(value = '') {
  return value.replace(/(?:\.(\d+))?(?:Z|\+00:00)$/, (_, fraction = '') => `.${fraction.padEnd(9, '0')}Z`)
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
  verificationStatus: string; paperId: string
}
interface FieldDto { value: string; reported: boolean; evidence: EvidenceDto[] }
interface AnalysisDto { createdAt: string; fields: Record<string, FieldDto> }
interface PaperDetailDto {
  paper: PaperDto; relevanceStatus: string; readingStatus: string; userNote: string | null; analysis: AnalysisDto | null
}
interface MatrixDto { rows: { paper: { id: string }; rank: PaperRank | null }[] }
type FullTextSource = 'semantic_scholar_pdf' | 'semantic_scholar_html' | 'openalex_pdf' | 'openalex_html'
  | 'arxiv_html' | 'arxiv_pdf' | 'paperswithcode_markdown' | 'abstract_only' | 'unavailable'
interface LeaderboardEvidence { entry: string; paperUrl: string; sourceUrl: string; relation?: 'evaluation' | 'reference' | null }
interface LeaderboardEntry {
  entry: string; sourceUrl: string
  evaluationPaperUrl?: string | null; referencePaperUrl?: string | null; paperFiltered: boolean
}
interface SearchDto {
  id: string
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
    relevance: 0, abstract: p.abstractText ?? '', level,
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
  const [gapDtos, directionDtos, historyPage, journey, turns] = await Promise.all([
    apiRequest<GapDto[]>('GET', `/projects/${id}/gaps`).catch((e: unknown) => {
      loadErrors.gaps = true
      if (e instanceof ApiError) loadErrors.gapsReason = `${e.message} (HTTP ${e.status})`
      return [] as GapDto[]
    }),
    apiRequest<DirectionDto[]>('GET', `/projects/${id}/directions`).catch(() => [] as DirectionDto[]),
    apiRequest<{ content: HistoryEventDto[] }>('GET', `/projects/${id}/history`).catch(() => null),
    apiRequest<JourneyDto>('GET', `/projects/${id}/journey`).catch(() => null),
    apiRequest<WorkspaceTurnDto[]>('GET', `/projects/${id}/chat/messages`).catch(() => { loadErrors.chat = true; return [] }),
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
    automaticSearchRequested: project.automaticSearchRequested,
    project: summary,
    profile: toProfile(session),
    profileMeta: toProfileMeta(session),
    clarification: toClarification(session),
    journey: journey ? toJourney(journey) : null,
    messages: [
      ...items.map((m) => ({ ...toChatMessage(m), timestamp: m.timestamp, clarification: true })),
      ...(turns ?? []).flatMap((t): ChatMessage[] => [
        ...(t.userText ? [{ id: `${t.id}-user`, role: 'user' as const, text: t.userText, timestamp: t.createdAt, clarification: false }] : []),
        { ...reportMessage(t), clarification: false },
      ]),
    ].sort((a, b) => chatTimestamp(a.timestamp).localeCompare(chatTimestamp(b.timestamp))),
    papers: details.map((d) => toPaper(d, ranks.get(d.paper.id))), analyses, evidence,
    gaps: gapDtos.map((g) => {
      const base = toGap(g, evidence)
      return { ...base, ...verified.get(g.id)?.gap, status: base.status, type: base.type, claimOrigin: base.claimOrigin,
        verificationBrief: base.verificationBrief, checks: base.checks, updatedAt: base.updatedAt }
    }),
    directions: [
      ...reports.flatMap((r) => r?.directions ?? []),
      ...directionDtos.filter((d) => !verifiedDirectionIds.has(d.id)).map((d, i) => toDirection(d, i + 1)),
    ],
    history: (historyPage?.content ?? []).map(toHistory),
    searchScope: { sources: [], queries: [], ranAt: summary.updatedAt, totalRetrieved: details.length },
  }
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
const LEGACY_REGENERATE_KEYWORDS_REQUEST = 'tạo lại từ khóa tìm kiếm'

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
    const event = raw as { type?: string; text?: string; delta?: string; view?: ClarificationView; status?: number; code?: string; message?: string } | null
    if (event?.type === 'status' && typeof event.text === 'string') update({ type: 'status', scope: 'clarification', text: event.text })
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

interface SearchOptions {
  query?: string | null
  published_after?: string | null
  newest?: boolean
  most_cited?: boolean
  min_citations?: number | null
  limit?: number
}

/** Searches literature and reports the number actually linked, not merely attempted. */
async function findPapers(bundle: ProjectBundle, options?: SearchOptions, update?: UpdateAgent) {
  const id = bundle.project.id
  // The confirmed profile's own search query is better than the raw idea; fall back to the idea when there is none
  let query = options?.query?.trim() || bundle.clarification?.searchQuery?.trim() || bundle.project.originalIdea
  const byProfile = !options?.query?.trim() && bundle.profileMeta?.searchReady
  const filters = options ? {
    fromPublicationDate: options.published_after ?? undefined, newest: options.newest, perPage: options.limit,
    ...(options.most_cited ? { mostCited: true } : {}),
    ...(options.min_citations != null ? { minCitations: options.min_citations } : {}),
  } : {}
  update?.({ type: 'status', text: 'Searching Semantic Scholar for papers…' })
  let res = await apiRequest<SearchDto>('POST', `/projects/${id}/literature-searches`, { ...(byProfile ? {} : { query }), ...filters })
  // A confirmed scope may differ from the original idea after the user edits the brief.
  if (res.results.length === 0 && !options?.query && !bundle.profileMeta?.searchReady && query !== bundle.project.originalIdea) {
    update?.({ type: 'status', text: 'Retrying Semantic Scholar with the original idea…' })
    query = bundle.project.originalIdea
    res = await apiRequest<SearchDto>('POST', `/projects/${id}/literature-searches`, { query, ...filters })
  }
  update?.({ type: 'status', text: res.results.length
    ? `Semantic Scholar returned ${res.results.length} ${res.results.length === 1 ? 'paper' : 'papers'}. Adding candidates…`
    : 'No papers made the ranked list. You can check the pre-filter results in the Papers tab.' })
  return { ...await linkCandidates(bundle, res.results.map((r) => r.paper.id)), searchId: res.id,
    retrieved: res.results.length, query }
}

async function linkCandidates(bundle: ProjectBundle, ids: string[]): Promise<{ added: number; failed: number }> {
  const known = new Set(bundle.papers.map((p) => p.id))
  const fresh = [...new Set(ids)].filter((pid) => !known.has(pid))
  const id = bundle.project.id
  const linked = await Promise.allSettled(fresh.map((pid) => apiRequest<{ newlyLinked?: boolean }>('POST', `/projects/${id}/papers/${pid}`)))
  const added = linked.filter((r) => r.status === 'fulfilled' && r.value?.newlyLinked !== false).length
  return { added, failed: linked.filter((r) => r.status === 'rejected').length }
}

/** Extracts the matrix fields of every included paper that has not been analysed yet, one at a time. */
async function analysePapers(bundle: ProjectBundle, update?: UpdateAgent): Promise<{ done: number; failed: string[]; skipped: boolean }> {
  const analysed = new Set(bundle.analyses.map((a) => a.paperId))
  const todo = bundle.papers.filter((p) => p.selection === 'selected' && !analysed.has(p.id))
  if (todo.length === 0) return { done: 0, failed: [], skipped: true }
  let done = 0
  const failed: string[] = []
  for (const [index, p] of todo.entries()) {
    const progress = index > 0 ? ` · ${done} done` : ''
    update?.({ type: 'status', text: `Analysing paper ${index + 1}/${todo.length}${progress}…` })
    try {
      await apiRequest('POST', `/projects/${bundle.project.id}/papers/${p.id}/analyze`)
      done++
    } catch (e) {
      failed.push(e instanceof ApiError ? e.message : 'unknown error')
    }
  }
  return { done, failed, skipped: false }
}

export function describeError(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Please try again.'
  // The gap engine runs at most a couple of requests at once: say what to do instead of showing the raw code.
  if (/GAP_ENGINE_BUSY/.test(e.message)) return 'The AI is already working on another gap search. Please wait a few minutes until it finishes, then try again; there is no need to resend the request.'
  if (e.status === 408) return e.message
  if (e.status === 503) return `The service is temporarily unavailable: ${e.message}`
  if (e.status === 504) return `The service took too long to respond: ${e.message}`
  if (e.status === 502) return `The AI request did not succeed: ${e.message}`
  if (e.status === 0) return `Could not reach the server: ${e.message}`
  return e.message
}

/** The four quick replies the UI offers. They are matched exactly, before any keyword guessing. */
const COMMAND_INTENT: Record<string, Intent> = {
  'find papers': 'papers', 'compare methods': 'compare', 'show research gaps': 'gaps', 'suggest directions': 'directions',
  'tìm bài báo': 'papers', 'so sánh bài báo': 'compare', 'tìm khoảng trống nghiên cứu': 'gaps', 'gợi ý hướng nghiên cứu': 'directions',
}
const COMMANDS = new Set(Object.keys(COMMAND_INTENT))

export type Intent = 'papers' | 'compare' | 'gaps' | 'directions' | 'help'

type WorkspacePlan =
  | ({ action: 'search_papers' } & SearchOptions)
  | { action: 'compare_papers'; paper_ids: string[] | null }
  | { action: 'get_paper_details'; paper_id: string | null; doi: string | null }
  | { action: 'explore_citations'; paper_id: string; relation: 'citations' | 'references'; limit: number }
  | { action: 'recommend_papers'; paper_ids: string[]; exclude_paper_ids: string[]; limit: number }
  | { action: 'find_gaps' | 'show_directions' }
  | { action: 'verify_gap'; gap_id: string | null }
  | { action: 'respond'; message: string }

async function searchReply(bundle: ProjectBundle, options?: SearchOptions, live?: LiveAgent): Promise<AgentReply> {
  const { added, failed, searchId, retrieved, query } = await findPapers(bundle, options, live?.update)
  const scope = options?.published_after ? ` published since ${options.published_after}` : ''
  const ranking = options?.most_cited ? ', sorted by citation count (highest first)' : ''
  const note = failed ? ` ${failed} ${failed === 1 ? 'paper' : 'papers'} could not be added to the project.` : ''
  const text = `Semantic Scholar returned ${retrieved} ${retrieved === 1 ? 'paper' : 'papers'}${scope} for “${query}”${ranking}. ${added} new ${added === 1 ? 'paper was' : 'papers were'} added to the project.${note}`
  if (live && searchId) {
    live.update({ type: 'status', text: 'Writing a summary of the results…' })
    try {
      const turn = await streamReport(bundle.project.id, 'papers', live, text, { searchId })
      return { message: { id: turn.id, role: 'agent', text: turn.text, resultTab: 'papers', timestamp: turn.createdAt },
        tab: 'papers', reload: true }
    } catch {
      return { message: { id: `a${Date.now()}`, role: 'agent',
        text: `${text}\n\nThe summary stream was interrupted. Reload the project to check the saved results.` },
        tab: 'papers', reload: true }
    }
  }
  return { message: { id: `a${Date.now()}`, role: 'agent', text }, tab: 'papers', reload: added > 0 }
}

async function streamReport(projectId: string, section: WorkspaceTurnDto['section'], live: LiveAgent,
  executionNote: string, ids: { searchId?: string; verification?: AgentReply['verification']; benchmarkSelection?: BenchmarkSelection } = {}): Promise<WorkspaceTurnDto> {
  let turn: WorkspaceTurnDto | undefined
  const endpoint = section === 'papers' ? 'paper-report' : 'report'
  const source = section === 'papers' ? { searchId: ids.searchId } : { section, ...ids.verification,
    ...(ids.benchmarkSelection ? { benchmarkSelection: ids.benchmarkSelection } : {}) }
  await apiEventStream(`/projects/${projectId}/chat/${endpoint}/stream`,
    { requestId: crypto.randomUUID(), text: live.question, ...source, executionNote }, (raw) => {
      const event = raw as { type?: string; delta?: string; turn?: WorkspaceTurnDto } | null
      if (event?.type === 'text' && typeof event.delta === 'string') live.update({ type: 'text', delta: event.delta })
      if (event?.type === 'done' && event.turn?.section === section) turn = event.turn
    })
  if (!turn) throw new Error('Report stream ended without a saved turn')
  return turn
}

async function runWorkspaceTool(bundle: ProjectBundle, text: string, expected?: WorkspacePlan['action'], live?: LiveAgent, activeGapId?: string, benchmarkSelection?: BenchmarkSelection): Promise<AgentReply> {
  live?.update({ type: 'status', text: 'Reading the request and choosing an action…' })
  const report = bundle.messages?.slice().reverse().find(message => message.resultTab === 'gaps')
  const plan = await apiRequest<WorkspacePlan>('POST', `/projects/${bundle.project.id}/chat/plan`, {
    text, ...(activeGapId ? { activeGapId } : {}), ...(report?.gapReferences?.length ? { gapReportId: report.id } : {}),
  })
  if (expected && plan.action !== expected && plan.action !== 'respond') throw new ApiError('The request after the command does not match the selected command. Nothing was run.', 400)
  switch (plan.action) {
    case 'search_papers': return searchReply(bundle, plan, live)
    case 'get_paper_details':
    case 'explore_citations':
    case 'recommend_papers': return sourceReply(bundle, plan, live?.update)
    case 'compare_papers': {
      if (plan.paper_ids !== null) {
        const ids = new Set(plan.paper_ids)
        if (!ids.size || ids.size !== plan.paper_ids.length || [...ids].some((id) => !bundle.papers.some((p) => p.id === id))) {
          throw new ApiError('The paper list has changed. Reload the project before comparing.', 409)
        }
        const changes = bundle.papers.filter((p) => (p.selection === 'selected') !== ids.has(p.id))
        if (changes.length) live?.update({ type: 'status', text: 'Updating the included papers…' })
        const updates = await Promise.allSettled(changes.map((p) => patchPaper(bundle.project.id, p.id, { selection: ids.has(p.id) ? 'selected' : 'candidate' })))
        if (updates.some((r) => r.status === 'rejected')) {
          throw new ApiError('Not every included paper could be updated. Reload the project to check before trying again.', 502)
        }
        bundle = { ...bundle, papers: bundle.papers.map((p) => ids.has(p.id) ? { ...p, selection: 'selected' } : p.selection === 'selected' ? { ...p, selection: 'candidate' } : p) }
      }
      const result = await executeAgent(bundle, 'Compare methods', undefined, live, undefined, benchmarkSelection)
      return plan.paper_ids === null ? result : { ...result, reload: true }
    }
    case 'find_gaps': return executeAgent(bundle, 'Show research gaps', undefined, live)
    case 'verify_gap': {
      if (plan.gap_id) return executeAgent(bundle, text, plan.gap_id, live)
      const current = await apiRequest<Pick<GapDto, 'id' | 'title'>[]>('GET', `/projects/${bundle.project.id}/gaps`)
      const byId = new Map(current.map(gap => [gap.id, gap]))
      const order = new Set([...(report?.gapReferences ?? []).map(gap => gap.id), ...byId.keys()])
      const gapOptions = [...order].flatMap(id => byId.get(id) ?? []).slice(0, 20)
      return { message: { id: `a${Date.now()}`, role: 'agent', gapOptions,
        text: gapOptions.length
          ? 'Which gap do you want to verify?' + (byId.size > gapOptions.length ? ' You can also pick others in the Gaps tab.' : '')
          : 'This project has no gaps to verify yet. Find research gaps first.' } }
    }
    case 'show_directions': return executeAgent(bundle, 'Suggest directions', undefined, live)
    case 'respond': return { message: { id: `a${Date.now()}`, role: 'agent', text: plan.message,
      options: ['Find papers', 'Compare methods', 'Show research gaps', 'Suggest directions'] } }
    default: throw new ApiError('Could not determine a safe action. Please state your request more clearly.', 502)
  }
}

interface SourcePaper {
  id: string | null
  metadata: {
    sourceProvider: string; externalId: string | null; title: string | null; authors: string[]
    publicationYear: number | null; venue: string | null; doi: string | null; sourceUrl: string | null
    abstractText: string | null; citationCount: number | null
  }
}

const markdownText = (text: string) => text.replace(/[\\`*_{}[\]()<>#$|~]/g, '\\$&')

async function sourceReply(bundle: ProjectBundle, plan: Extract<WorkspacePlan, { action: 'get_paper_details' | 'explore_citations' | 'recommend_papers' }>, update?: UpdateAgent): Promise<AgentReply> {
  const checking = {
    get_paper_details: 'Looking up the paper at its source…',
    explore_citations: 'Looking up the citation network…',
    recommend_papers: 'Finding related papers on Semantic Scholar…',
  }[plan.action]
  update?.({ type: 'status', text: checking })
  const results = await apiRequest<SourcePaper[]>('POST', `/projects/${bundle.project.id}/chat/sources`, plan)
  const detail = plan.action === 'get_paper_details'
  const heading = detail ? 'Details from the source'
    : plan.action === 'recommend_papers' ? 'Related papers from Semantic Scholar'
      : plan.relation === 'citations' ? 'Papers that cite the original' : 'Papers cited by the original'
  if (!detail && results.some((paper) => paper.id)) update?.({ type: 'status', text: 'Saving candidate papers from the source…' })
  const linked = detail ? { added: 0, failed: 0 } : await linkCandidates(bundle, results.flatMap((p) => p.id ? [p.id] : []))
  const rows = results.map(({ metadata: p }, i) => {
    let link = ''
    try {
      const url = new URL(p.sourceUrl || (p.doi ? `https://doi.org/${p.doi}` : ''))
      if (/^https?:$/.test(url.protocol)) link = ` · [Open source](<${url.href.replace(/[<>()]/g, (c) => encodeURIComponent(c))}>)`
    } catch { /* A missing/invalid source URL is not a paper lookup failure. */ }
    const info = [p.authors?.join(', '), p.publicationYear, p.venue, p.doi ? `DOI: ${p.doi}` : null,
      p.citationCount == null ? null : `${p.citationCount} ${p.citationCount === 1 ? 'citation' : 'citations'}`, `Source: ${p.sourceProvider}`]
      .filter((v) => v != null && v !== '').map((v) => markdownText(String(v))).join(' · ')
    return `${i + 1}. **${markdownText(p.title || 'Untitled source')}**${link}\n\n   ${info}` +
      (detail ? `\n\n${p.abstractText ? markdownText(p.abstractText) : 'The source provides no abstract.'}` : '')
  })
  const note = detail ? 'Shows only the metadata/abstract provided by the source, not a full-text analysis. Your included papers were not changed.'
    : `Added ${linked.added} new candidate ${linked.added === 1 ? 'paper' : 'papers'}; papers you included earlier are unchanged.` +
      (linked.failed ? ` ${linked.failed} ${linked.failed === 1 ? 'paper' : 'papers'} could not be added; reload the project to check before trying again.` : '') +
      (plan.action === 'explore_citations' ? ' A citation link does not show agreement or disagreement.' : ' Similar-paper suggestions are not a judgement of paper quality.')
  return { message: { id: `a${Date.now()}`, role: 'agent', text: `### ${heading}\n\n${rows.length ? rows.join('\n\n') : 'The source returned no matching papers.'}\n\n${note}` },
    tab: detail ? undefined : 'papers', reload: linked.added > 0 || linked.failed > 0 }
}

/**
 * Keywords are whole words: "research" must not count as "search", or "Show research gaps" would start a
 * literature search.
 */
export function intentOf(text: string): Intent {
  const t = text.toLowerCase().trim()
  if (COMMAND_INTENT[t]) return COMMAND_INTENT[t]
  if (/\b(papers?|find|search)\b|bài|tìm/.test(t)) return 'papers'
  if (/\b(compare|matrix|method|analy[sz]e)\b|so sánh/.test(t)) return 'compare'
  if (/\bgaps?\b|thiếu|khoảng trống/.test(t)) return 'gaps'
  if (/\b(directions?|propose|suggest)\b|hướng|đề xuất/.test(t)) return 'directions'
  return 'help'
}

/**
 * The agent: routes a message to the matching backend action. While the idea is still being clarified, anything
 * that is not one of the quick commands is an answer to the clarifying question.
 */
export async function askAgent(bundle: ProjectBundle, text: string, requestedGapId?: string, update?: UpdateAgent, initialIdea = false, activeGapId?: string, benchmarkSelection?: BenchmarkSelection): Promise<AgentReply> {
  const live = update && !demoEnabled() ? { question: text, update } : undefined
  if (initialIdea && !demoEnabled()) return clarificationReply(bundle.project.id, text, live?.update, { initialIdea })
  const command = parseChatCommand(text)
  if (text.trimStart().startsWith('/') && !command) throw new ApiError('Unknown command. Type / to see the available commands.', 400)
  if (command && !command.request) return { message: { id: `a${Date.now()}`, role: 'agent', text: 'Opened the section you chose.' }, tab: command.tab }
  const instruction = command?.request ? `${command.request}${command.args ? `. ${command.args}` : ''}` : text
  const action = { papers: 'search_papers', matrix: 'compare_papers', gaps: 'find_gaps', directions: 'show_directions' } as const
  const result = command?.args && command.request && !demoEnabled()
    ? await runWorkspaceTool(bundle, instruction, action[command.tab as keyof typeof action], live, activeGapId, benchmarkSelection)
    : await executeAgent(bundle, command?.request ?? instruction, requestedGapId, live, command?.request ? undefined : activeGapId, benchmarkSelection)
  if (!result.report || !result.tab || !['matrix', 'gaps', 'directions'].includes(result.tab)) return result
  const section = result.tab as Exclude<WorkspaceTurnDto['section'], 'papers'>
  const selection = section === 'matrix' ? benchmarkSelection : undefined
  live?.update({ type: 'status', text: 'Preparing the table and writing the report…' })
  try {
    const turn: WorkspaceTurnDto = live
      ? await streamReport(bundle.project.id, section, live, result.message.text, { verification: result.verification, benchmarkSelection: selection })
      : demoEnabled()
        ? await demo.researchReport(bundle.project.id, text, section, result.message.text)
        : await apiRequest<WorkspaceTurnDto>('POST', `/projects/${bundle.project.id}/chat/report`, {
          requestId: crypto.randomUUID(), text, section, executionNote: result.message.text,
          ...result.verification,
          ...(selection ? { benchmarkSelection: selection } : {}),
        })
    return { ...result, reload: true, message: reportMessage(turn) }
  } catch (error) {
    return { ...result, tab: undefined, message: { ...result.message,
      text: `${result.message.text}\n\nThe message with the table could not be created or saved. ${describeError(error)} The action was not re-run automatically; reload the project to check.`,
    } }
  }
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

async function executeAgent(bundle: ProjectBundle, text: string, requestedGapId?: string, live?: LiveAgent, activeGapId?: string, benchmarkSelection?: BenchmarkSelection): Promise<AgentReply> {
  const t = text.toLowerCase().trim()
  const reply = (body: string, tab?: ResultsTab, options?: string[], reload?: boolean): AgentReply =>
    ({ message: { id: `a${Date.now()}`, role: 'agent', text: body, options }, tab, reload })

  const clarifying = bundle.project.stages.find((s) => s.id === 'clarify')?.status !== 'completed'
  const confirmsProfile = (clarifying || !!bundle.profileMeta) && /^xác nhận\s*[.!]*$/.test(t.replace(/\s+/g, ' '))
  const intent = requestedGapId ? 'gaps' : intentOf(text)
  if (demoEnabled()) {
    if (requestedGapId) return reply('Sample data: open a real project to verify gaps.', 'gaps')
    const r = await demo.askAgent(bundle, COMMANDS.has(t) || !clarifying ? intent : 'help', clarifying && !COMMANDS.has(t))
    return { message: { ...r.message, clarification: clarifying && !COMMANDS.has(t) }, tab: r.tab as ResultsTab | undefined, reload: r.reload, report: !!r.tab && ['matrix', 'gaps', 'directions'].includes(r.tab) }
  }
  if ((clarifying || confirmsProfile || t === regenerateKeywordsRequest.toLowerCase() || t === LEGACY_REGENERATE_KEYWORDS_REQUEST) && !COMMANDS.has(t) && !requestedGapId) {
    return clarificationReply(bundle.project.id, text, live?.update, { expectedRevision: confirmsProfile ? bundle.clarification?.revision : undefined })
  }

  if (!clarifying && !COMMANDS.has(t) && !requestedGapId) {
    try {
      return await runWorkspaceTool(bundle, text, undefined, live, activeGapId, benchmarkSelection)
    } catch (error) {
      return reply(describeError(error), undefined, undefined, true)
    }
  }

  if (intent === 'papers') {
    try {
      return await searchReply(bundle, undefined, live)
    } catch (error) {
      if (live) return reply(describeError(error), undefined, undefined, true)
      return reply('The literature search did not succeed. Please try again in a few minutes.')
    }
  }
  if (intent === 'compare') {
    const r = await analysePapers(bundle, live?.update)
    if (r.skipped) {
      if (benchmarkSelection && !bundle.analyses.length) {
        return { ...reply('Comparing benchmark results from the chosen search.', 'matrix'), report: true }
      }
      return bundle.analyses.length
        ? { ...reply('The analysed papers are shown side by side in the comparison table. An empty cell means the paper does not report that information.', 'matrix'), report: true }
        : reply('Include the papers you want to compare first.', 'papers', ['Find papers'])
    }
    const note = r.failed.length ? ` ${r.failed.length} ${r.failed.length === 1 ? 'paper' : 'papers'} could not be analysed (${r.failed[0]}).` : ''
    return { ...reply(
      r.done > 0
        ? `Analysed ${r.done} ${r.done === 1 ? 'paper' : 'papers'}. An empty cell means the paper does not report that information.${note}`
        : `The papers could not be analysed.${note}`,
      r.done > 0 || benchmarkSelection ? 'matrix' : undefined, undefined, r.done > 0,
    ), report: r.done > 0 || !!benchmarkSelection }
  }
  if (requestedGapId) {
    try {
      live?.update({ type: 'status', text: 'Checking the selected gap…' })
      const gaps = await apiRequest<Pick<GapDto, 'id'>[]>('GET', `/projects/${bundle.project.id}/gaps`)
      if (!gaps.some((g) => g.id === requestedGapId)) {
        return reply('This gap is no longer available. Reload the project and choose another gap.', 'gaps', undefined, true)
      }
      const res = await verifyGap(bundle.project.id, requestedGapId, live?.update)
      const proposals = res.directions.filter((direction) => direction.source === 'verification' && direction.selection === 'proposed').length
      const extra = proposals
        ? ` ${proposals} research ${proposals === 1 ? 'direction was' : 'directions were'} proposed.`
        : ' No research directions were proposed from this result.'
      const status = { candidate: 'not verified yet', needs_verification: 'needs more verification', evidence_supported: 'supported by evidence', refuted: 'not supported by evidence' }[res.gap.status]
      return { ...reply(
        `Checked “${res.gap.title}” against ${res.paperCount} ${res.paperCount === 1 ? 'paper' : 'papers'}: ${status}.${extra}`,
        'gaps', undefined, true), report: true,
        verification: { verificationGapId: requestedGapId, verificationSnapshotId: res.snapshotId } }
    } catch (e) {
      const why = e instanceof ApiError && e.message ? ` (${e.message})` : ' because of the AI service or the literature source'
      return reply(`Gap verification did not succeed${why}. Please try again in a few minutes.`)
    }
  }
  if (intent === 'gaps') {
    if (bundle.analyses.length === 0) {
      return reply('Research gaps need compared papers first. Compare your included papers now:', undefined, ['Compare methods'])
    }
    try {
      live?.update({ type: 'status', text: 'Cross-checking the analysed papers for gaps…' })
      const gaps = await apiRequest<unknown[]>('POST', `/projects/${bundle.project.id}/gaps/generate`, {})
      return { ...reply(
        gaps.length > 0
          ? `Found ${gaps.length} potential research ${gaps.length === 1 ? 'gap' : 'gaps'}. These are proposals, not confirmed findings: check the supporting quotes for each gap.`
          : 'No well-supported gaps were found in the analysed papers. You can add more literature or include different papers.',
        'gaps', undefined, true,
      ), report: true }
    } catch (e) {
      return reply(describeError(e))
    }
  }
  if (intent === 'directions') {
    if (bundle.directions.length > 0) return { ...reply('Here are the research directions based on your gaps.', 'directions'), report: true }
    return bundle.gaps.length
      ? reply('No research directions have been proposed for these gaps yet.')
      : reply('Research directions are proposed from research gaps. Find gaps first:', undefined, ['Show research gaps'])
  }
  return reply(
    'I can find papers, compare them, find research gaps or suggest research directions. What would you like to do next?',
    undefined, ['Find papers', 'Compare methods', 'Show research gaps', 'Suggest directions'],
  )
}

// ---- journey, profile, evidence, papers, project -------------------------------------------

/** Marks a journey step done; the server refuses when its real conditions are not met (400 with the reason). */
export async function advanceStage(projectId: string, stage: StageId, completionNote?: string): Promise<void> {
  if (demoEnabled()) return demo.advanceStage(projectId, stage)
  await apiRequest('POST', `/projects/${projectId}/journey/advance`, { stage: JOURNEY_STAGE_OUT[stage], completionNote })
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

export async function searchAfterClarification(bundle: ProjectBundle, update: UpdateAgent): Promise<ChatMessage> {
  update({ type: 'status', text: 'Searching for papers using the confirmed profile…' })
  if (demoEnabled()) {
    const reply = await askAgent(bundle, 'Find papers', undefined, update)
    return { ...reply.message, automaticPaperReport: true, clarification: false }
  }
  let turn: WorkspaceTurnDto | undefined
  await apiEventStream(`/projects/${bundle.project.id}/chat/clarification-search/stream`, {}, (raw) => {
    const event = raw as { type?: string; delta?: string; turn?: WorkspaceTurnDto } | null
    if (event?.type === 'text' && typeof event.delta === 'string') update({ type: 'text', delta: event.delta })
    if (event?.type === 'done' && event.turn?.section === 'papers') turn = event.turn
  }, 450000)
  if (!turn) throw new ApiError('The paper search stream was interrupted. You can try again.', 502)
  return { id: turn.id, role: 'agent', text: turn.text, resultTab: 'papers', timestamp: turn.createdAt, automaticPaperReport: true, clarification: false }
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
interface ReportPaperDto { provider: string; externalId: string | null; title: string; year: number | null; venue: string | null; doi: string | null; url: string | null; stance: string; claim: string; quote: string | null; confidence: number | null; evidenceId: string | null }
interface DirectionReportDto { id: string; title: string; researchQuestion: string; rationale: string; method: string; resources: string[]; contribution: string; uncertainties: string[]; novelty: number | null; noveltyRationale: string; feasibility: number | null; feasibilityRationale: string; impact: number | null; impactRationale: string; selection: string; verificationProposal?: boolean }
interface VerificationReportDto {
  snapshotId?: string; gapId: string; gapTitle: string; gapDescription: string; gapType?: string; status: string; reasoningSummary: string; knownLimitations: string[]
  insufficientEvidence: boolean; novelty: AssessmentDto | null; feasibility: AssessmentDto | null; impact: AssessmentDto | null
  papers: ReportPaperDto[]; directions: DirectionReportDto[]
}
interface SelectDirectionResponse { selection: string }

const DIRECTION_STATUS: Record<string, Direction['selection']> = { SELECTED: 'selected', PROPOSED: 'proposed', REJECTED: 'dismissed', ALTERNATIVE: 'proposed' }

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
    knownLimitations: r.knownLimitations.filter(Boolean), questions: r.directions.map((d) => d.researchQuestion),
    iterations: { used: 1, max: 1 }, stopReason: r.insufficientEvidence ? 'insufficient evidence' : undefined,
    updatedAt: new Date().toISOString(),
    verification: { status: r.status, insufficientEvidence: r.insufficientEvidence, novelty: r.novelty,
      feasibility: r.feasibility, impact: r.impact, papers: r.papers },
  }
  const directions: Direction[] = r.directions.map((d, i) => ({
    id: d.id, gapId: r.gapId, rank: i + 1, title: d.title.replace(/^\s*\d+[.)]\s+/, ''), problemStatement: d.rationale,
    researchQuestion: d.researchQuestion, rationale: d.rationale, method: d.method,
    resources: d.resources, contribution: d.contribution, counterEvidence: [], uncertainties: d.uncertainties,
    novelty: { value: d.novelty, rationale: d.noveltyRationale },
    feasibility: { value: d.feasibility, rationale: d.feasibilityRationale },
    impact: { value: d.impact, rationale: d.impactRationale },
    feasibilityFactors: [], selection: DIRECTION_STATUS[d.selection] ?? 'proposed',
    source: d.verificationProposal === false ? undefined : 'verification',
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
  if (e.paperId) return { id: e.id, paperId: e.paperId, quote: e.evidenceText, location: str(loc.location), kind, verification }
  const abstractOnly = loc.abstractOnly === true
  const provider = str(loc.provider) ?? 'External source'
  const quote = str(loc.quote) ?? ''
  const doi = str(loc.doi)
  return {
    id: e.id, paperId: '', kind, verification, quote,
    claim: str(loc.claim) ?? (quote ? undefined : str(e.evidenceText)),
    location: quote ? `${provider} · ${abstractOnly ? 'abstract only' : 'quote from the source'}` : undefined,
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

export interface BenchmarkSelection { searchId: string; benchmark: string }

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

export interface PaperPdfEvidence {
  uploadId: string
  paperId?: string | null
  matchedPaperId?: string | null
  title: string
  readStatus: string
  evidence: BenchmarkEvidence
  reviewReasons: string[]
}

const paperPdfPath = (projectId: string) => `/projects/${projectId}/papers/pdf`

export interface PaperPdfBenchmarkSuggestion {
  benchmark: string
  page: number
}

export function suggestPaperPdfBenchmarks(projectId: string, file: File): Promise<PaperPdfBenchmarkSuggestion[] | null> {
  if (demoEnabled()) return Promise.resolve(null)
  const body = new FormData()
  body.set('file', file)
  return apiRequest('POST', `${paperPdfPath(projectId)}/benchmark-suggestions`, body, 25000)
}

export function inspectPaperPdf(projectId: string, file: File, benchmark: string): Promise<PaperPdfEvidence> {
  if (demoEnabled()) throw new Error('PDF uploads are available in your own projects.')
  const body = new FormData()
  body.set('file', file)
  body.set('benchmark', benchmark)
  return apiRequest('POST', `${paperPdfPath(projectId)}/inspect`, body)
}

export function confirmPaperPdf(projectId: string, uploadId: string, title?: string): Promise<PaperPdfEvidence> {
  return apiRequest('POST', `${paperPdfPath(projectId)}/${uploadId}/confirm`, title ? { title } : {})
}

export function listPaperPdfEvidence(projectId: string, benchmark?: string): Promise<PaperPdfEvidence[]> {
  if (demoEnabled()) return Promise.resolve([])
  const query = benchmark ? `?${new URLSearchParams({ benchmark })}` : ''
  return apiRequest('GET', `${paperPdfPath(projectId)}${query}`)
}

export function getPaperPdfFile(projectId: string, uploadId: string): Promise<Blob> {
  return apiBlob(`${paperPdfPath(projectId)}/${uploadId}/file`)
}

export interface StoredPaperPdf { uploadId: string; paperId: string; title: string }

export function uploadPaperPdf(projectId: string, file: File, title?: string): Promise<StoredPaperPdf> {
  if (demoEnabled()) throw new Error('PDF uploads are available in your own projects.')
  const body = new FormData()
  body.set('file', file)
  if (title?.trim()) body.set('title', title.trim())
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

export interface PastSearch { id: string; provider: string; query: string; status: string; resultCount: number; createdAt: string; error: string | null; benchmarkSearch?: boolean; benchmarks?: string[]; afterClarification?: boolean; pdfScreened?: boolean }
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

export async function discoverBenchmarkSuggestions(projectId: string): Promise<BenchmarkSuggestions> {
  if (demoEnabled()) return { suggestions: [], searched: true }
  return apiRequest('POST', `/projects/${projectId}/benchmark-suggestions/discover`, undefined, 110_000)
}

export async function searchOpenAlexPapers(projectId: string, query: string, benchmarkName?: string): Promise<{ id: string }> {
  if (demoEnabled()) throw new Error('OpenAlex search is available in your own projects.')
  const fromPublicationDate = benchmarkName
    ? new Date(Date.now() - 3 * 365 * 86_400_000).toISOString().slice(0, 10) : undefined
  return apiRequest('POST', `/projects/${projectId}/literature-searches`,
    { query, benchmarkName, provider: 'openalex', perPage: 20, fromPublicationDate })
}

export interface BenchmarkChoice {
  plan: { name: string; task: string; arxiv?: string | null; doi?: string | null; documentation?: string | null }
  query: string
  scope: string | null
  survey: boolean
  fields?: Record<string, unknown>
}

export async function discoverProfileBenchmarks(projectId: string): Promise<BenchmarkChoice[]> {
  if (demoEnabled()) throw new Error('Benchmark discovery is available in your own projects.')
  return apiRequest('POST', `/projects/${projectId}/literature-searches/benchmarks`, {})
}

export function startBenchmarkPaperSearch(projectId: string, choice: BenchmarkChoice): Promise<{ id: string; status: string }> {
  if (demoEnabled()) throw new Error('Benchmark paper searches are available in your own projects.')
  return apiRequest('POST', `/projects/${projectId}/literature-searches/benchmark-runs`, choice)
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
/** Links the papers of an earlier search that are not in the project yet. Returns how many were added. */
export async function addSearchResults(projectId: string, searchId: string, known: string[]): Promise<number> {
  if (demoEnabled()) return 0
  const res = await apiRequest<SearchDto>('GET', `/literature-searches/${searchId}`)
  const have = new Set(known)
  const fresh = (res?.results ?? []).map((r) => r.paper.id).filter((id) => !have.has(id))
  const done = await Promise.allSettled(fresh.map((pid) => apiRequest('POST', `/projects/${projectId}/papers/${pid}`)))
  return done.filter((d) => d.status === 'fulfilled').length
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
  update?.({ type: 'status', text: 'Finding sources and checking evidence for the gap…' })
  const report = await apiRequest<VerificationReportDto>('POST', `/projects/${projectId}/gaps/${gapId}/verification`)
  return { ...mapReport(report), snapshotId: report.snapshotId }
}

/** Persists a direction choice through the M6 endpoint; callers handle failures. */
export async function persistDirection(projectId: string, directionId: string, selected: boolean) {
  await apiRequest<SelectDirectionResponse>('POST', `/projects/${projectId}/directions/${directionId}/selection`, { selected })
}
