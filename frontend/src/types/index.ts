// Domain types mirror docs §4/§6 of the SEApp spec.

export type Provenance = 'user' | 'paper' | 'ai'
export type FieldStatus = 'missing' | 'inferred' | 'tentative' | 'confirmed'

export type StageId =
  | 'idea' | 'clarify' | 'literature' | 'understand' | 'gaps' | 'validate' | 'direction'
export type StageStatus = 'not_started' | 'in_progress' | 'needs_review' | 'completed'

export interface StageState { id: StageId; status: StageStatus; note?: string }

export interface ProjectSummary {
  id: string
  title: string
  originalIdea: string
  domain: string
  currentStage: StageId
  updatedAt: string
  paperCount: number
  gapCount: number
  stages: StageState[]
}

export interface ProfileField {
  deferred?: boolean
  notApplicable?: boolean
  key: string
  label: string
  hint: string
  value: string
  status: FieldStatus
  source: Provenance
}

export interface EvidenceReference {
  label: string
  evidenceId?: string | null
  location?: string | null
  title: string
  claim?: string | null
  quote?: string | null
  protocolQuote?: string | null
  url?: string | null
  sectionUrl?: string | null
}

export interface ChatMessage {
  id: string
  role: 'agent' | 'user'
  text: string
  /** Quick-reply suggestions, always including an explicit "I don't know yet". */
  options?: string[]
  evidenceReferences?: EvidenceReference[]
  explain?: string
  steps?: string[]
  timestamp?: string
  /**
   * true: a turn of the clarifying conversation, shown in the Clarify chat. false: a workflow step's request or
   * reply (search, compare, gaps, directions), whose results show in that step's own tab instead of the chat.
   * Unset while a request is still pending.
   */
  clarification?: boolean
}

export type ExtractionLevel = 'full_text' | 'abstract_only' | 'metadata_only'

/** Where a paper stands in the project's research matrix; score is 0–100, the sum of `breakdown`. */
export interface PaperRank {
  rank: number
  score: number
  breakdown: Record<string, number>
}

export interface Paper {
  id: string
  title: string
  authors: string[]
  year: number
  venue: string
  doi: string | null
  url: string
  citations: number
  citationsKnown?: boolean
  abstract: string
  level: ExtractionLevel
  selection: 'candidate' | 'selected' | 'excluded'
  duplicateOf?: string
  readStatus: 'unread' | 'reading' | 'read'
  tags: string[]
  /** The user's own note, kept apart from anything extracted from the paper. */
  note?: string
  rank?: PaperRank
}

export type MatrixFieldKey =
  | 'problem' | 'objective' | 'context' | 'sample' | 'methodology' | 'dataset'
  | 'metrics' | 'findings' | 'limitations' | 'futureWork'

export interface MatrixCell {
  /** null ⇒ not reported in the source. We never infer a value. */
  value: string | null
  origin: 'extracted' | 'user_edited'
  evidenceId?: string
  evidenceIds?: string[]
}

export interface Evidence {
  id: string
  paperId: string
  quote: string
  claim?: string
  /** Only set when the source gave us a real location. */
  location?: string
  sourceUrl?: string
  sectionUrl?: string
  kind: 'limitation' | 'finding' | 'method' | 'future_work' | 'context' | 'supporting' | 'counter'
  /** Set when the quote comes from a paper outside the project (a literature check), not from one of its papers. */
  external?: { title: string; provider: string; year?: number; venue?: string; doi?: string; url?: string; abstractOnly: boolean }
  verification: 'verified' | 'unchecked' | 'unverifiable' | 'rejected' | 'needs_review'
}

export interface PaperAnalysis {
  scope?: 'FULL_TEXT' | 'ABSTRACT' | 'METADATA'
  paperId: string
  cells: Record<MatrixFieldKey, MatrixCell>
  extractedAt: string
}

export type GapType =
  | 'Population' | 'Context' | 'Methodological' | 'Evaluation / Outcome'
  | 'Dataset' | 'Replication' | 'Theoretical' | 'Application' | 'Other'
export type GapStatus = 'candidate' | 'needs_verification' | 'evidence_supported' | 'refuted'

export interface GapEvidenceLink {
  evidenceId: string
  relation: 'supporting' | 'contradicting' | 'contextual'
  explanation: string
  /** Explicit author statement vs. a conclusion the system drew. */
  claimKind: 'explicit_limitation' | 'system_inference'
}

export interface VerificationCheck {
  id: string
  label: string
  result: 'pass' | 'warn' | 'fail' | 'pending'
  detail: string
}

export interface CounterSearch {
  query: string
  source: string
  resultsReviewed: number
  relevantFound: number
  paperIds: string[]
}

export interface CitationAnchor { text: string; evidenceIds: string[] }

export interface Gap {
  id: string
  title: string
  description: string
  type: GapType
  claimOrigin?: 'explicit_limitation' | 'system_inference'
  verificationBrief?: {
    citationAnchors?: CitationAnchor[]
    claim?: string
    scope?: { problem?: string; population?: string | null; context?: string | null; method?: string | null; dataset?: string | null; outcome?: string | null }
    assumptions?: { id: string; statement: string }[]
    refutationCriteria?: { questionId: string; observation: string; effect: string; scopeMatch: string }[]
  } | null
  status: GapStatus
  reasoning: string
  links: GapEvidenceLink[]
  relatedPaperIds: string[]
  checks: VerificationCheck[]
  counterSearches: CounterSearch[]
  knownLimitations: string[]
  questions: string[]
  iterations: { used: number; max: number }
  stopReason?: string
  updatedAt: string
  verification?: {
    citationAnchors?: CitationAnchor[] | null
    status: string
    insufficientEvidence: boolean
    novelty: ScoreItem | null; feasibility: ScoreItem | null; impact: ScoreItem | null
    papers: { provider: string; externalId: string | null; title: string; url: string | null; doi: string | null
       stance: string; claim: string; quote: string | null; evidenceId: string | null; pdfPage?: number | null;
       location?: string | null; sectionUrl?: string | null }[]
  }
}

export interface ScoreItem { value: number | null; rationale: string } // 1–5, or unknown
export interface Direction {
  id: string
  gapId: string
  citationAnchors?: CitationAnchor[]
  rank: number
  title: string
  problemStatement: string
  researchQuestion: string
  rationale: string
  method: string
  resources: string[]
  contribution: string
  counterEvidence: string[]
  uncertainties: string[]
  novelty: ScoreItem
  feasibility: ScoreItem
  impact: ScoreItem
  feasibilityFactors: { label: string; level: 'good' | 'ok' | 'risk'; note: string }[]
  selection: 'proposed' | 'selected' | 'dismissed'
  /** false when the novelty/feasibility/impact scores are placeholders because nothing has scored this direction yet. */
  assessed?: boolean
  source?: 'verification'
  unverifiedDraft?: boolean
}

export interface HistoryEvent {
  id: string
  at: string
  actor: 'user' | 'system' | 'ai'
  title: string
  detail?: string
  /** The journey step the event belongs to; absent when the server did not record one. */
  stage?: StageId
}

/** One step of the research journey as the server sees it, with what is stopping the user from finishing it. */
export interface JourneyStep {
  id: StageId
  status: StageStatus
  unlocked: boolean
  canComplete: boolean
  /** Why the step cannot be completed yet; null when it can. */
  blockedReason: string | null
  note?: string
}
export interface Journey { current: StageId; percent: number; steps: JourneyStep[]; hint: string }

/** State of the clarifying conversation that the profile screen needs for review and confirm. */
export interface ProfileMeta {
  version: number
  status: string
  searchReady: boolean
  canReview: boolean
  canConfirm: boolean
  blocking: string[]
  lastReviewedVersion: number | null
  openQuestions?: string[]
  issues?: { id: string; description: string; fingerprint: string }[]
}

/** What the clarifying agent is waiting for, and the search terms the profile has produced so far. */
export interface Clarification {
  revision?: number
  /** The detail the open question is about, and why it is being asked (e.g. MISSING). */
  pending: { field: string; reason: string } | null
  pendingTurn: { clientTurnId: string; phase: string } | null
  searchQuery: string | null
  searchQueries?: string[]
  keywordState?: 'MISSING' | 'CURRENT' | 'STALE'
  keywords: { core: string[]; synonyms: string[]; optional: string[] }
}

export interface ProjectBundle {
  comparison?: { keyFindings: string; evidenceReferences: EvidenceReference[]; coverageNote?: string }
  automaticSearchRequested?: boolean
  automaticSearchCompleted?: boolean
  loadErrors?: { matrix?: boolean; gaps?: boolean; gapsReason?: string; verification?: boolean }
  project: ProjectSummary
  profile: ProfileField[]
  profileMeta: ProfileMeta | null
  clarification: Clarification | null
  journey: Journey | null
  messages: ChatMessage[]
  papers: Paper[]
  analyses: PaperAnalysis[]
  evidence: Evidence[]
  gaps: Gap[]
  directions: Direction[]
  history: HistoryEvent[]
  searchScope: { sources: string[]; queries: string[]; ranAt: string; totalRetrieved: number }
}
