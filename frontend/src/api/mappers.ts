/** Pure mapping from backend DTOs to the UI's domain types (kept free of fetch so it is unit-testable). */
import type {
  Clarification, ChatMessage, Direction, Evidence, Gap, GapEvidenceLink, GapStatus, GapType, HistoryEvent, Journey, ProfileField, ProfileMeta,
  StageId, StageStatus, FieldStatus, Provenance,
} from '@/types'

// ---- backend shapes -------------------------------------------------------------------------

export interface GapDto {
  id: string; title: string; description: string; gapType: string; claimOrigin: string; verificationStatus: string
  reasoningSummary: string | null; knownLimitations: string[]
  verificationBrief: (NonNullable<Gap['verificationBrief']> & { verificationQuestions?: { id: string; question: string }[] }) | null
  evidenceLinks: { evidenceId: string; relation: string; explanation: string | null }[]
  questions: { id: string; text: string; rationale: string | null }[]
  directions: { id: string; title: string }[]
  reviewedAt: string | null; createdAt: string
}

export interface DirectionDto {
  id: string; gapId: string | null; researchQuestionId: string | null; title: string; problemStatement: string | null
  rationale: string | null; proposedMethod: string | null; selectionStatus: string; selectedAt: string | null; createdAt: string
  details?: {
    researchQuestion: string | null; resources: string[]; contribution: string | null; uncertainties: string[]
    novelty: number | null; noveltyRationale: string; feasibility: number | null; feasibilityRationale: string
    impact: number | null; impactRationale: string
    unverifiedDraft?: boolean
    citationAnchors?: Direction['citationAnchors']
  }
}

export interface ClarificationReply { kind?: string; question?: string | null; options?: string[]; explanation?: string | null }
export interface ClarificationView {
  sessionId: string; revision: number; runStatus: string
  profile?: { version: number; clarificationStatus: string; profileData?: {
    fields?: Record<string, ProfileFieldDto>
    search_keywords?: KeywordsDto
    keyword_state?: Clarification['keywordState']
    keyword_version?: number | null
    unresolved_questions?: string[]
    conflicts?: NonNullable<ProfileMeta['issues']>
    scope_issues?: NonNullable<ProfileMeta['issues']>
  } } | null
  pendingQuestion?: { questionId?: string; field: string; reason: string } | null
  initialSearchQuery?: string | null
  readiness?: { search_ready?: boolean; can_review?: boolean; can_confirm?: boolean; blocking_reasons?: string[] }
  lastReviewedVersion?: number | null
  pendingTurn?: { clientTurnId: string; phase: string } | null
  reply?: ClarificationReply | null
  displayText?: string | null
  steps?: string[]
}
export interface KeywordsDto { queries?: string[]; core_terms?: unknown[]; synonyms?: unknown[]; optional_terms?: unknown[] }
export interface ProfileFieldDto { value: unknown; status?: string; origin?: string; deferred?: boolean; not_applicable?: boolean }
export interface ClarificationMessageDto {
  id: string; sequence: number; role: string; text: string | null; reply?: ClarificationReply | null; steps?: string[]; timestamp: string
}

export interface HistoryEventDto {
  id: string; timestamp: string; actor: string; stage: string | null; title: string; detail: string | null
  metadata?: Record<string, unknown> | null
}

// ---- gaps -----------------------------------------------------------------------------------

/** Backend `GapType` enum name -> UI label. Single source for every gap mapper. */
export const GAP_TYPE: Record<string, GapType> = {
  POPULATION: 'Population', CONTEXT: 'Context', METHODOLOGICAL: 'Methodological', EVALUATION: 'Evaluation / Outcome',
  DATASET: 'Dataset', REPRODUCIBILITY: 'Replication', THEORETICAL: 'Theoretical', APPLICATION: 'Application', OTHER: 'Other',
}
/** Backend `GapVerificationStatus` enum name -> UI status. */
export const GAP_STATUS: Record<string, GapStatus> = {
  PROPOSED: 'candidate', UNDER_VERIFICATION: 'needs_verification', NEEDS_REVIEW: 'needs_verification',
  EVIDENCE_SUPPORTED: 'evidence_supported', UNSUPPORTED: 'refuted', CONTRADICTED: 'refuted',
}
/** Unknown or missing backend gap types fall back to 'Other'. */
export function toGapType(raw: string | null | undefined): GapType {
  return (raw && GAP_TYPE[raw]) || 'Other'
}
const RELATION: Record<string, GapEvidenceLink['relation']> = {
  SUPPORTING: 'supporting', CONTRADICTING: 'contradicting', CONTEXTUAL: 'contextual',
}

/** UI status -> backend verification status, for the user's own verdict on a gap. */
export const GAP_VERDICT = { evidence_supported: 'EVIDENCE_SUPPORTED', refuted: 'UNSUPPORTED', needs_verification: 'NEEDS_REVIEW' } as const

export function toGap(d: GapDto, evidence: Evidence[]): Gap {
  const paperOf = new Map(evidence.map((e) => [e.id, e.paperId]))
  const claimKind: GapEvidenceLink['claimKind'] = d.claimOrigin === 'EXPLICIT_LIMITATION' ? 'explicit_limitation' : 'system_inference'
  const links: GapEvidenceLink[] = d.evidenceLinks.map((l) => ({
    evidenceId: l.evidenceId, relation: RELATION[l.relation] ?? 'contextual', explanation: l.explanation ?? '', claimKind,
  }))
  const related = [...new Set(links.map((l) => paperOf.get(l.evidenceId)).filter((p): p is string => !!p))]
  return {
    id: d.id, title: d.title, description: d.description, type: toGapType(d.gapType),
    status: GAP_STATUS[d.verificationStatus] ?? 'candidate', reasoning: d.reasoningSummary ?? '', links, relatedPaperIds: related,
    claimOrigin: claimKind, verificationBrief: d.verificationBrief,
    // The engine lists what should be checked; nothing has been checked yet, so every item stays "pending".
    checks: (d.verificationBrief?.verificationQuestions ?? []).map((q) => ({
      id: q.id, label: q.question, result: 'pending' as const, detail: 'Not checked yet',
    })),
    counterSearches: [],
    knownLimitations: d.knownLimitations ?? [], questions: d.questions.map((q) => q.text),
    iterations: { used: 1, max: 1 }, updatedAt: d.reviewedAt ?? d.createdAt,
  }
}

// ---- directions -----------------------------------------------------------------------------

export const DIRECTION_STATUS: Record<string, Direction['selection']> = {
  PROPOSED: 'proposed', SELECTED: 'selected', REJECTED: 'dismissed', ALTERNATIVE: 'proposed',
}
export const DIRECTION_OUT: Record<Direction['selection'], string> = { proposed: 'PROPOSED', selected: 'SELECTED', dismissed: 'REJECTED' }

const UNSCORED = { value: 0, rationale: 'Not assessed yet' }

export function toDirection(d: DirectionDto, rank: number): Direction {
  const details = d.details
  const problemStatement = (d.problemStatement ?? '').replace(/\*\*([^*\n]+)\*\*/g, '$1')
  const assessed = details?.novelty != null && details.feasibility != null && details.impact != null
  const unknown = details?.unverifiedDraft ? { value: null, rationale: '' } : UNSCORED
  return {
    id: d.id, gapId: d.gapId ?? '', rank, title: d.title, problemStatement,
    researchQuestion: details?.researchQuestion ?? problemStatement, rationale: d.rationale ?? '', method: d.proposedMethod ?? '',
    resources: details?.resources ?? [], contribution: details?.contribution ?? '', counterEvidence: [],
    uncertainties: details?.uncertainties ?? [], citationAnchors: details?.citationAnchors,
    novelty: details?.novelty == null ? unknown : { value: details.novelty, rationale: details.noveltyRationale },
    feasibility: details?.feasibility == null ? unknown : { value: details.feasibility, rationale: details.feasibilityRationale },
    impact: details?.impact == null ? unknown : { value: details.impact, rationale: details.impactRationale },
    feasibilityFactors: [], selection: DIRECTION_STATUS[d.selectionStatus] ?? 'proposed',
    assessed: details?.unverifiedDraft || assessed, unverifiedDraft: details?.unverifiedDraft,
    source: details?.unverifiedDraft ? 'verification' : undefined,
  }
}

// ---- clarification --------------------------------------------------------------------------

function normalizeSteps(steps?: string[] | null): string[] | undefined {
  const clean = (steps ?? []).map((step) => step.trim()).filter(Boolean)
  return clean.length ? clean : undefined
}

/** One chat bubble from a stored conversation message. */
export function toChatMessage(m: ClarificationMessageDto): ChatMessage {
  const agent = m.role !== 'USER'
  const content = clarificationContent(m.text, m.reply)
  return {
    id: m.id, role: agent ? 'agent' : 'user', text: agent ? content.text : (m.text ?? ''),
    options: agent ? content.options : undefined,
    explain: agent ? content.explain : undefined,
    steps: agent ? normalizeSteps(m.steps) : undefined,
  }
}

function clarificationContent(displayText: string | null | undefined, reply: ClarificationReply | null | undefined) {
  const text = stripOfflineBanner(displayText?.trim() || reply?.question?.trim() || '')
  const explanation = reply?.explanation?.trim()
  const options = [...new Set(reply?.options?.filter((option) => option.trim()))]
  // The clarification renderer can add this choice only to the numbered text.
  // Matched against the AI's own wording, which is Vietnamese or English depending on the conversation language.
  for (const unknown of ['Chưa biết — hãy gợi ý thêm theo hồ sơ hiện có', 'I\'m not sure — suggest more based on the current profile']) {
    if (reply && text.includes(unknown) && !options.includes(unknown)) options.push(unknown)
  }
  return { text, options: options.length ? options : undefined, explain: explanation && !text.includes(explanation) ? explanation : undefined }
}

/** Offline mode prefixes replies with a rehearsal notice; the notice belongs in the log, not the chat. */
function stripOfflineBanner(text: string): string {
  return text.split('\n').filter((l) => !l.startsWith('FAKE/OFFLINE')).join('\n').trim() || text
}

/** The agent's answer to the turn that was just sent. */
export function replyFromView(view: ClarificationView, id: string): ChatMessage {
  const content = clarificationContent(view.displayText, view.reply)
  const steps = normalizeSteps(view.steps)
  return {
    id, role: 'agent', ...content, ...(steps ? { steps } : {}), text: content.text || 'I updated the problem profile.',
  }
}

const FIELD_LABELS: Record<string, [string, string]> = {
  topic: ['Topic', 'The general subject.'], domain: ['Field', 'The research field.'],
  research_problem: ['Research problem', 'What is not yet known.'], research_objective: ['Objective', 'What you want to achieve.'],
  target: ['Who', 'The group you study.'], context: ['Setting', 'Where it happens.'],
  phenomenon_or_intervention: ['Intervention', 'The factor or solution being examined.'],
  expected_outcome: ['Outcome', 'The effect you care about.'], outcome_measure: ['Measure', 'How the outcome is observed.'],
  comparison: ['Comparison', 'What it is compared against.'], constraints: ['Constraints', 'Limits on time, data or resources.'],
}
const FIELD_STATUS: Record<string, FieldStatus> = { MISSING: 'missing', INFERRED: 'inferred', TENTATIVE: 'tentative', CONFIRMED: 'confirmed' }

export function toProfile(view: ClarificationView | null): ProfileField[] {
  const fields = view?.profile?.profileData?.fields
  if (!fields) return []
  return Object.entries(fields).map(([key, f]) => {
    const [label, hint] = FIELD_LABELS[key] ?? [key, '']
    const value = Array.isArray(f.value) ? f.value.map((v) => (typeof v === 'object' && v ? (v as { value?: string }).value ?? '' : String(v))).join('; ') : f.value == null ? '' : String(f.value)
    const source: Provenance = f.origin === 'USER' ? 'user' : 'ai'
    return { key, label, hint, value, status: FIELD_STATUS[f.status ?? 'MISSING'] ?? 'missing', source,
      deferred: f.deferred, notApplicable: f.not_applicable }
  })
}

// ---- history --------------------------------------------------------------------------------

const STAGE_BY_JOURNEY: Record<string, StageId> = {
  IDEA_CLARIFICATION: 'clarify', LITERATURE_DISCOVERY: 'literature', PAPER_ANALYSIS: 'understand',
  GAP_DISCOVERY: 'gaps', GAP_VERIFICATION: 'validate', DIRECTION_SELECTION: 'direction',
}

const STAGE_NAME: Record<string, string> = {
  IDEA_CLARIFICATION: 'Clarify idea', LITERATURE_DISCOVERY: 'Find papers', PAPER_ANALYSIS: 'Compare papers',
  GAP_DISCOVERY: 'Find gaps', GAP_VERIFICATION: 'Validate gaps', DIRECTION_SELECTION: 'Choose direction',
}
const WORKFLOW_NAME: Record<string, string> = { GAP_DISCOVERY: 'Gap search', GAP_VERIFICATION: 'Gap validation' }
const after = (text: string, sep = ': ') => (text.includes(sep) ? text.slice(text.indexOf(sep) + sep.length) : text)
const words = (code: string) => code.toLowerCase().replaceAll('_', ' ')

/**
 * The server writes these lines in Vietnamese with raw enum names. The event's metadata says what happened, so the
 * English line is built from that; free text that belongs to the user (paper, gap and direction titles) is kept.
 */
export function toHistory(e: HistoryEventDto): HistoryEvent {
  const actor = e.actor?.toLowerCase()
  const m = e.metadata ?? {}
  let title = e.title
  let detail: string | undefined = e.detail ?? undefined
  const stageName = typeof m.stage === 'string' ? (STAGE_NAME[m.stage] ?? words(m.stage)) : undefined

  if (typeof m.projectPaperId === 'string') {
    title = m.relevanceStatus === 'SELECTED' ? 'Paper included' : m.relevanceStatus === 'REJECTED' ? 'Paper excluded' : 'Paper updated'
    detail = (e.detail ?? '').replace(/\s*\[[A-Z_]+\]\s*$/, '')
  } else if (typeof m.gapId === 'string') {
    title = `Gap proposed: ${after(e.title)}`
  } else if (typeof m.directionId === 'string') {
    title = `Direction: ${after(e.title)}`
    detail = typeof m.selectionStatus === 'string' ? `Status: ${words(m.selectionStatus)}` : undefined
  } else if (typeof m.agentRunId === 'string') {
    const wf = typeof m.workflowType === 'string' ? (WORKFLOW_NAME[m.workflowType] ?? words(m.workflowType)) : 'AI'
    title = `AI run: ${wf}`
    detail = typeof m.status === 'string' ? `Status: ${words(m.status)}` : undefined
  } else if (stageName) {
    const done = m.status === 'COMPLETED'
    title = done ? `Finished: ${stageName}` : `Started: ${stageName}`
    // A completion note written by the user is theirs and is kept; the generated default is not
    // The generated default is "Finished: <step>" (older rows: Vietnamese "Hoàn thành chặng X" or a translation ending in the raw stage enum)
    const generated = e.detail?.startsWith('Finished: ') || e.detail?.startsWith('Hoàn thành chặng') || (typeof m.stage === 'string' && e.detail?.trim().endsWith(m.stage))
    detail = done && e.detail && !generated ? e.detail : undefined
  }
  return {
    id: e.id, at: e.timestamp, actor: actor === 'user' || actor === 'ai' ? actor : 'system', title, detail,
    stage: (e.stage && STAGE_BY_JOURNEY[e.stage]) || undefined,
  }
}

// ---- profile review state -------------------------------------------------------------------

export function toProfileMeta(view: ClarificationView | null): ProfileMeta | null {
  if (!view?.profile) return null
  const r = view.readiness ?? {}
  const data = view.profile.profileData
  const issues = [...(data?.conflicts ?? []), ...(data?.scope_issues ?? [])]
  return {
    version: view.profile.version, status: view.profile.clarificationStatus, searchReady: !!r.search_ready,
    canReview: !!r.can_review, canConfirm: !!r.can_confirm, blocking: r.blocking_reasons ?? [],
    openQuestions: (data?.unresolved_questions ?? []).map((question) =>
      question.replace(/^\[[a-z_]+\]\s*/, '')),
    issues,
    lastReviewedVersion: view.lastReviewedVersion ?? null,
  }
}

/** Blocking reasons come as codes such as "MISSING:domain" or "MISSING:target|context"; say what is wrong in plain words. */
export function describeBlocking(code: string): string {
  const [kind, field] = code.split(':')
  const label = field
    ? field.split('|').map((part) => FIELD_LABELS[part]?.[0] ?? part).join(' or ')
    : ''
  switch (kind) {
    case 'MISSING': return `Add ${label || 'a required detail'}`
    case 'UNCONFIRMED': return `Confirm ${label || 'a required detail'}`
    default: return code.replaceAll('_', ' ').toLowerCase()
  }
}

// ---- journey --------------------------------------------------------------------------------

export interface JourneyDto {
  currentStage: string; overallProgressPercentage: number; nextActionHint: string | null
  stages: { stage: string; status: string; completionNote: string | null; isUnlocked?: boolean; unlocked?: boolean; canComplete: boolean; guardReason: string | null }[]
}

export function toJourney(d: JourneyDto): Journey {
  return {
    current: STAGE_BY_JOURNEY[d.currentStage] ?? 'clarify', percent: d.overallProgressPercentage, hint: d.nextActionHint ?? '',
    steps: d.stages.map((s) => ({
      id: STAGE_BY_JOURNEY[s.stage] ?? 'clarify', status: s.status.toLowerCase() as StageStatus,
      unlocked: s.isUnlocked ?? s.unlocked ?? false, canComplete: s.canComplete, blockedReason: s.guardReason ?? null,
      note: s.completionNote ?? undefined,
    })),
  }
}

/** UI stage id -> the backend's journey stage name, for "mark this step done". */
export const JOURNEY_STAGE_OUT: Record<string, string> = Object.fromEntries(Object.entries(STAGE_BY_JOURNEY).map(([k, v]) => [v, k]))

// ---- what the clarifying agent is asking ----------------------------------------------------

const termText = (t: unknown): string => (typeof t === 'string' ? t : t && typeof t === 'object' ? String((t as { term?: unknown; value?: unknown }).term ?? (t as { value?: unknown }).value ?? '') : '')
const terms = (list: unknown[] | undefined): string[] => (list ?? []).map(termText).map((t) => t.trim()).filter(Boolean)

export function toClarification(view: ClarificationView | null): Clarification | null {
  if (!view) return null
  const data = view.profile?.profileData
  const keywordState = data?.keyword_state === 'CURRENT' && data.keyword_version !== view.profile?.version
    ? 'STALE' : data?.keyword_state
  const k = keywordState === 'STALE' || keywordState === 'MISSING' ? undefined : data?.search_keywords
  return {
    revision: view.revision,
    pending: view.pendingQuestion ? { field: view.pendingQuestion.field, reason: view.pendingQuestion.reason } : null,
    pendingTurn: view.pendingTurn ?? null,
    searchQuery: data?.search_keywords?.queries?.[0] ?? (keywordState === 'STALE' ? null : view.initialSearchQuery ?? null),
    ...(data?.search_keywords?.queries ? { searchQueries: data.search_keywords.queries } : {}),
    keywordState,
    keywords: { core: terms(k?.core_terms), synonyms: terms(k?.synonyms), optional: terms(k?.optional_terms) },
  }
}

/** The name of a profile detail as the user sees it ("research_problem" -> "Research problem"). */
export function fieldName(key: string): string {
  return FIELD_LABELS[key]?.[0] ?? key.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
}
