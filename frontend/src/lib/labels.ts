import type {
  Evidence, ExtractionLevel, FieldStatus, GapStatus, MatrixFieldKey, Paper, Provenance, StageId, StageStatus,
} from '@/types'

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral' | 'brand'

/** Matrix columns in reading order, with a one-line hint shown as helper text. */
export const FIELDS: { key: MatrixFieldKey; label: string; hint: string }[] = [
  { key: 'problem', label: 'Research problem', hint: 'The problem the paper addresses.' },
  { key: 'objective', label: 'Objective', hint: 'The stated aim, question or hypothesis.' },
  { key: 'context', label: 'Target context', hint: 'Domain, population or setting.' },
  { key: 'sample', label: 'Sample', hint: 'Participants or units studied.' },
  { key: 'methodology', label: 'Methodology', hint: 'Approach or study design actually used.' },
  { key: 'dataset', label: 'Dataset', hint: 'Datasets or corpora used.' },
  { key: 'metrics', label: 'Evaluation metrics', hint: 'How results were measured.' },
  { key: 'findings', label: 'Main findings', hint: 'Principal results the authors report.' },
  { key: 'limitations', label: 'Limitations', hint: 'Limitations stated by the authors.' },
  { key: 'futureWork', label: 'Future work', hint: 'Future work the authors propose.' },
]
/**
 * Columns the comparison table shows by default: how each study was done, on what data, what it found and where it
 * falls short (the last feeds the gap search). The other columns stay one tick away in "Visible columns".
 */
export const DEFAULT_MATRIX_FIELDS: MatrixFieldKey[] = ['methodology', 'dataset', 'findings', 'limitations']
export const fieldLabel = (k: MatrixFieldKey) => FIELDS.find((f) => f.key === k)!.label

/**
 * The research journey: six numbered steps (everything after the legacy `idea` stage, which is part of Clarify).
 * `label` is the step's name in the stepper, the journey summary and the home cards; the workspace tab that holds the
 * step has its own shorter name (see `DOCK_LABELS`).
 */
export const STAGES: { id: StageId; label: string; path: string; hint: string }[] = [
  { id: 'idea', label: 'Clarify idea', path: '', hint: 'Describe your starting idea' },
  { id: 'clarify', label: 'Clarify idea', path: 'clarify', hint: 'Answer a few questions and confirm your research profile' },
  { id: 'literature', label: 'Find papers', path: 'papers', hint: 'Search for papers and include the ones you want to use' },
  { id: 'understand', label: 'Compare papers', path: 'matrix', hint: 'Compare the included papers side by side in a matrix' },
  { id: 'gaps', label: 'Find gaps', path: 'gaps', hint: 'Find candidate research gaps backed by evidence' },
  { id: 'validate', label: 'Validate gaps', path: 'gaps?status=needs_verification', hint: 'Check each gap against its evidence and counter-evidence' },
  { id: 'direction', label: 'Choose direction', path: 'directions', hint: 'Pick the research direction you want to pursue' },
]

/** Workspace tabs. Free to open in any order; `validate` is just a filter on the gaps page. */
export const SECTIONS: { id: StageId; label: string; path: string }[] = [
  { id: 'clarify', label: 'Clarify', path: 'clarify' },
  { id: 'literature', label: 'Papers', path: 'papers' },
  { id: 'understand', label: 'Compare', path: 'matrix' },
  { id: 'gaps', label: 'Gaps', path: 'gaps' },
  { id: 'direction', label: 'Directions', path: 'directions' },
]

export const STAGE_STATUS: Record<StageStatus, { label: string; tone: Tone }> = {
  not_started: { label: 'Not started', tone: 'neutral' },
  in_progress: { label: 'In progress', tone: 'info' },
  needs_review: { label: 'Needs your review', tone: 'warn' },
  completed: { label: 'Done', tone: 'ok' },
}

export const LEVEL: Record<ExtractionLevel, { label: string; short: string; tone: Tone; note: string }> = {
  full_text: { label: 'Full text', short: 'Full', tone: 'ok', note: 'Analysed from the full paper.' },
  abstract_only: {
    label: 'Abstract only', short: 'Abstract', tone: 'warn',
    note: 'Only the abstract was available. Method and limitation details are often missing.',
  },
  metadata_only: {
    label: 'Metadata only', short: 'Metadata', tone: 'bad',
    note: 'Only title and bibliographic data. Nothing can be extracted until text is available.',
  },
}

export const READ: Record<Paper['readStatus'], { label: string; tone: Tone }> = {
  unread: { label: 'Unread', tone: 'neutral' },
  reading: { label: 'Reading', tone: 'info' },
  read: { label: 'Read', tone: 'ok' },
}

export const VERIFICATION: Record<Evidence['verification'], { label: string; tone: Tone; note: string }> = {
  verified: { label: 'Verified quote', tone: 'ok', note: 'You checked this quote against the source.' },
  unchecked: { label: 'Not checked', tone: 'neutral', note: 'Not yet compared with the source text.' },
  unverifiable: { label: 'Unverifiable', tone: 'warn', note: 'Source text unavailable, so the quote cannot be matched.' },
  rejected: { label: 'Rejected', tone: 'bad', note: 'You marked this quote as not matching the source.' },
  needs_review: { label: 'Needs review', tone: 'warn', note: 'Flagged for a second look.' },
}

export const GAP_STATUS: Record<GapStatus, { label: string; tone: Tone; note: string }> = {
  evidence_supported: { label: 'Supported', tone: 'ok', note: 'You marked the evidence as supporting this gap.' },
  needs_verification: { label: 'Needs verification', tone: 'warn', note: 'Some checks warn or fail.' },
  candidate: { label: 'Candidate', tone: 'neutral', note: 'Not verified yet.' },
  refuted: { label: 'Not supported', tone: 'bad', note: 'You marked this gap as not supported.' },
}

export const FIELD_STATUS: Record<FieldStatus, { label: string; tone: Tone }> = {
  confirmed: { label: 'Confirmed', tone: 'ok' },
  tentative: { label: 'Tentative', tone: 'warn' },
  inferred: { label: 'Suggested by AI', tone: 'info' },
  missing: { label: 'Missing', tone: 'bad' },
}

export const PROVENANCE: Record<Provenance, string> = { user: 'You', paper: 'Paper', ai: 'AI' }

const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const formatDate = (iso: string) => dateFmt.format(new Date(iso))
export const formatDateTime = (iso: string) => timeFmt.format(new Date(iso))

export const authorsShort = (a: string[]) => (a.length <= 2 ? a.join(', ') : `${a[0]} et al.`)
