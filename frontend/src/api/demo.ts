/**
 * SAMPLE MODE. Turned on at `/demo` (or `?demo=1`), it replaces every backend call with made-up data held in memory,
 * so every screen can be seen full without a backend or an AI key. Changes made on screen work until the page is
 * reloaded; nothing is saved anywhere. All titles, authors and quotes come from `mock-data.ts` and are fictional.
 */
import type {
  ChatMessage, Clarification, Direction, Journey, JourneyStep, ProfileMeta, ProjectBundle, ProjectSummary, StageId, StageState, StageStatus,
} from '@/types'
import { JOURNEY } from '@/lib/progress'
import { analyses, demoBundle, directions, evidence, gaps, papers, projectSummaries } from './mock-data'

const KEY = 'seapp.demo'

export function demoEnabled(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get('demo')
    if (q === '1') localStorage.setItem(KEY, '1')
    if (q === '0') localStorage.removeItem(KEY)
    return localStorage.getItem(KEY) === '1' || import.meta.env.VITE_DEMO === '1'
  } catch { return import.meta.env.VITE_DEMO === '1' }
}

export function setDemo(on: boolean) {
  try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY) } catch { /* storage blocked */ }
}

export const DEMO_USER = { name: 'Demo researcher', email: 'demo@seapp.dev' }

const pause = <T,>(v: T, ms = 220) => new Promise<T>((r) => setTimeout(() => r(v), ms))
const clone = <T,>(v: T): T => structuredClone(v)

// ---- the sample projects --------------------------------------------------------------------

const stages = (s: StageStatus[]): StageState[] =>
  (['idea', ...JOURNEY] as StageId[]).map((id, i) => ({ id, status: i === 0 ? 'completed' : s[i - 1] }))

const done = 'completed' as const
const going = 'in_progress' as const
const idle = 'not_started' as const

function subset(ids: string[], summary: ProjectSummary, extra: Partial<ProjectBundle> = {}): ProjectBundle {
  const keep = new Set(ids)
  const ev = evidence.filter((e) => keep.has(e.paperId))
  const evIds = new Set(ev.map((e) => e.id))
  const gs = gaps.filter((g) => g.links.some((l) => evIds.has(l.evidenceId)))
  return {
    ...clone(demoBundle),
    project: summary,
    papers: clone(papers.filter((p) => keep.has(p.id))),
    analyses: clone(analyses.filter((a) => keep.has(a.paperId))),
    evidence: clone(ev),
    gaps: clone(gs),
    directions: clone(directions.filter((d) => gs.some((g) => g.id === d.gapId))),
    ...extra,
  }
}

function build(): Map<string, ProjectBundle> {
  const full: ProjectBundle = { ...clone(demoBundle), project: { ...projectSummaries[0], stages: stages([done, done, done, done, going, idle]) } }
  // its clarification step is finished, so the details that step needs are confirmed
  full.profile = full.profile.map((f) => (['domain', 'research_problem'].includes(f.key) ? { ...f, status: 'confirmed' as const, source: 'user' as const } : f))
  const broadSummary: ProjectSummary = { ...projectSummaries[1], stages: stages([going, idle, idle, idle, idle, idle]) }
  const broad: ProjectBundle = {
    ...clone(demoBundle), project: broadSummary, papers: [], analyses: [], evidence: [], gaps: [], directions: [],
    messages: [
      { id: 'b1', role: 'user', text: 'AI in education' },
      { id: 'b2', role: 'agent', text: 'That topic is wide. Which part of education do you want to look at?', options: ['Teaching programming', 'Assessment and feedback', 'Student motivation', 'I don’t know yet'], explain: 'A narrower question gives better papers.' },
    ],
    profile: demoBundle.profile.map((f) => (f.key === 'topic' ? { ...f, value: 'AI in education', status: 'inferred' as const, source: 'ai' as const }
      : { ...f, value: '', status: 'missing' as const })),
    history: [{ id: 'bh1', at: '2026-10-10T08:05:00Z', actor: 'user', stage: 'idea', title: 'Project created from initial idea' }],
  }
  const lit = subset(['p2', 'p6', 'p4'], {
    id: 'feedback', title: 'Automated feedback for novice programmers', originalIdea: 'How good is automated feedback on programming exercises?',
    domain: 'Computing education', currentStage: 'literature', updatedAt: '2026-10-11T14:20:00Z', paperCount: 3, gapCount: 0,
    stages: stages([done, going, idle, idle, idle, idle]),
  }, { analyses: [], evidence: [], gaps: [], directions: [], messages: demoBundle.messages.slice(0, 2),
    history: demoBundle.history.filter((h) => h.stage === 'literature' || h.stage === 'clarify' || h.stage === 'idea') })
  const replication = subset(['p1', 'p7', 'p8'], {
    id: 'replication', title: 'Replicating conversational tutor studies', originalIdea: 'Do the results of conversational tutor studies replicate in a second institution?',
    domain: 'Computing education', currentStage: 'direction', updatedAt: '2026-10-09T16:40:00Z', paperCount: 3, gapCount: 1,
    stages: stages([done, done, done, done, done, done]),
  })
  const pilot = subset(['p5', 'p3'], {
    id: 'secondary', title: 'Generative AI among secondary-school coders', originalIdea: 'How do secondary-school learners use generative AI when coding?',
    domain: 'Computing education', currentStage: 'understand', updatedAt: '2026-10-08T09:10:00Z', paperCount: 2, gapCount: 0,
    stages: stages([done, done, going, idle, idle, idle]),
  }, { gaps: [], directions: [], history: demoBundle.history.filter((h) => !!h.stage && ['idea', 'clarify', 'literature'].includes(h.stage)) })

  const map = new Map<string, ProjectBundle>()
  for (const b of [full, broad, lit, replication, pilot]) {
    b.project.paperCount = b.papers.length
    b.project.gapCount = b.gaps.length
    map.set(b.project.id, b)
  }
  return map
}

let bundles: Map<string, ProjectBundle> | null = null
const store = () => (bundles ??= build())
const find = (id: string) => store().get(id)

// ---- derived views --------------------------------------------------------------------------

const REQUIRED = ['topic', 'domain', 'research_problem'] as const
let reviewed = new Set<string>()

function profileMetaOf(b: ProjectBundle): ProfileMeta {
  const blocking: string[] = REQUIRED.flatMap((k) => {
    const f = b.profile.find((x) => x.key === k)
    return !f?.value ? [`MISSING:${k}`] : f.status !== 'confirmed' ? [`UNCONFIRMED:${k}`] : []
  })
  const confirmed = b.project.stages.find((s) => s.id === 'clarify')?.status === 'completed'
  const isReviewed = reviewed.has(b.project.id)
  return {
    version: 1, status: confirmed ? 'CLARIFIED' : 'IN_PROGRESS', searchReady: confirmed, canReview: true,
    canConfirm: isReviewed && blocking.length === 0, blocking: confirmed ? [] : blocking, lastReviewedVersion: isReviewed ? 1 : null,
  }
}

/** The open question is about the first required detail that is not confirmed yet. */
function clarificationOf(b: ProjectBundle): Clarification {
  const meta = profileMetaOf(b)
  const next = meta.blocking[0]
  const [reason, field] = next ? next.split(':') : []
  const topic = b.profile.find((f) => f.key === 'topic')?.value
  const core = topic ? topic.split(/[;,]| and /).map((t) => t.trim()).filter(Boolean).slice(0, 3) : []
  return {
    pending: meta.status === 'CLARIFIED' || !field ? null : { field, reason },
    pendingTurn: null,
    searchQuery: core.length ? core.map((t) => `"${t}"`).join(' AND ') : null,
    keywords: { core, synonyms: core.length ? ['learning support', 'novice programmers'] : [], optional: core.length ? ['retention'] : [] },
  }
}

function canFinish(b: ProjectBundle, id: StageId): boolean {
  switch (id) {
    case 'clarify': return profileMetaOf(b).status === 'CLARIFIED'
    case 'literature': return b.papers.some((p) => p.selection === 'selected')
    case 'understand': return b.analyses.length > 0
    case 'gaps': return b.gaps.length > 0
    case 'validate': return b.gaps.some((g) => g.status !== 'candidate')
    case 'direction': return b.directions.some((d) => d.selection === 'selected')
    default: return false
  }
}

function journeyOf(b: ProjectBundle): Journey {
  const items = JOURNEY.map((id) => b.project.stages.find((s) => s.id === id)!)
  const current = items.find((s) => s.status !== 'completed')
  const steps: JourneyStep[] = items.map((s, i) => ({
    id: s.id, status: s.status, unlocked: i === 0 || items[i - 1].status === 'completed' || s.status !== 'not_started',
    canComplete: s.status === 'in_progress' && canFinish(b, s.id), blockedReason: null,
  }))
  const doneCount = items.filter((s) => s.status === 'completed').length
  return { current: current?.id ?? 'direction', percent: Math.round((doneCount / items.length) * 100), steps, hint: '' }
}

function view(b: ProjectBundle): ProjectBundle {
  const out = clone(b)
  out.project.paperCount = out.papers.length
  out.project.gapCount = out.gaps.length
  out.journey = journeyOf(out)
  out.profileMeta = profileMetaOf(out)
  out.clarification = clarificationOf(out)
  const current = out.journey.steps.find((s) => s.id === out.journey!.current)
  out.project.currentStage = current?.id ?? 'direction'
  return out
}

// ---- the calls the UI makes -----------------------------------------------------------------

export const demo = {
  researchReport: async (id: string, question: string, section: 'matrix' | 'gaps' | 'directions', note: string) => {
    const b = find(id)!
    const cell = (value: string | null | undefined) => (value || 'Not reported').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' / ')
    let table: string
    if (section === 'matrix') {
      table = '| Paper | Method | Findings | Limitations |\n| --- | --- | --- | --- |\n'
        + b.analyses.map((a) => `| ${cell(b.papers.find((p) => p.id === a.paperId)?.title)} | ${cell(a.cells.methodology?.value)} | ${cell(a.cells.findings?.value)} | ${cell(a.cells.limitations?.value)} |`).join('\n')
    } else if (section === 'gaps') {
      table = '| Gap | Type | Status | Rationale |\n| --- | --- | --- | --- |\n'
        + b.gaps.map((g) => `| ${cell(g.title)} | ${cell(g.type)} | ${cell(g.status)} | ${cell(g.reasoning)} |`).join('\n')
    } else {
      table = '| Research direction | Question | Method |\n| --- | --- | --- |\n'
        + b.directions.map((d) => `| ${cell(d.title)} | ${cell(d.researchQuestion)} | ${cell(d.method)} |`).join('\n')
    }
    const createdAt = new Date().toISOString()
    const turn = { id: crypto.randomUUID(), userText: question, section, createdAt,
      text: `This is **sample data**, not live AI commentary.\n\n${table}\n\n${note}` }
    b.messages.push({ id: `${turn.id}-user`, role: 'user', text: question, timestamp: createdAt },
      { id: turn.id, role: 'agent', text: turn.text, resultTab: section, timestamp: createdAt })
    return turn
  },
  listProjects: async (): Promise<ProjectSummary[]> =>
    pause([...store().values()].map((b) => view(b).project).sort((a, c) => c.updatedAt.localeCompare(a.updatedAt))),

  getProject: async (id: string): Promise<ProjectBundle | null> => { const b = find(id); return pause(b ? view(b) : null) },

  createProject: async (text: string): Promise<ProjectSummary> => {
    const id = `new-${Date.now()}`
    const b: ProjectBundle = {
      ...clone(demoBundle), papers: [], analyses: [], evidence: [], gaps: [], directions: [],
      project: {
        id, title: text.length > 60 ? `${text.slice(0, 57)}…` : text, originalIdea: text, domain: '', currentStage: 'clarify',
        updatedAt: new Date().toISOString(), paperCount: 0, gapCount: 0, stages: stages([going, idle, idle, idle, idle, idle]),
      },
      messages: [
        { id: 'n1', role: 'user', text },
        { id: 'n2', role: 'agent', text: 'Thanks, that is a good starting point. Who would you like to focus on?', options: ['University students', 'School students', 'Working professionals', 'I don’t know yet'], explain: 'Why I ask: the group you study changes which papers are relevant.' },
      ],
      profile: demoBundle.profile.map((f) => (f.key === 'topic' ? { ...f, value: text, status: 'inferred' as const, source: 'ai' as const } : { ...f, value: '', status: 'missing' as const })),
      history: [{ id: 'nh1', at: new Date().toISOString(), actor: 'user', stage: 'idea', title: 'Project created from initial idea' }],
    }
    store().set(id, b)
    return pause(view(b).project)
  },

  patchPaper: async (id: string, paperId: string, patch: { selection?: string; readStatus?: string }) => {
    const p = find(id)?.papers.find((x) => x.id === paperId)
    if (p) Object.assign(p, patch)
    return pause(undefined, 80)
  },
  reviewGap: async (id: string, gapId: string, verdict: string) => {
    const g = find(id)?.gaps.find((x) => x.id === gapId)
    if (g) g.status = verdict === 'refuted' ? 'refuted' : verdict === 'evidence_supported' ? 'evidence_supported' : 'needs_verification'
    return pause(undefined, 80)
  },
  selectDirection: async (id: string, directionId: string, selection: Direction['selection']) => {
    const b = find(id)
    if (b) for (const d of b.directions) d.selection = d.id === directionId ? selection : selection === 'selected' && d.selection === 'selected' ? 'proposed' : d.selection
    return pause(undefined, 80)
  },
  advanceStage: async (id: string, stage: StageId) => {
    const b = find(id)
    if (!b) return
    const i = JOURNEY.indexOf(stage)
    const set = (sid: StageId, status: StageStatus) => { const s = b.project.stages.find((x) => x.id === sid); if (s) s.status = status }
    set(stage, 'completed')
    if (i >= 0 && i < JOURNEY.length - 1) set(JOURNEY[i + 1], 'in_progress')
    return pause(undefined, 120)
  },
  setProfileField: async (id: string, field: string, value: string | string[]) => {
    const b = find(id)
    const f = b?.profile.find((x) => x.key === field)
    if (f) { f.value = Array.isArray(value) ? value.join('; ') : value; f.status = 'confirmed'; f.source = 'user' }
    reviewed.delete(id)
    return pause(undefined, 100)
  },
  reviewProfile: async (id: string) => { reviewed.add(id); return pause(undefined, 100) },
  confirmProfile: async (id: string, findPapers = false) => {
    const b = find(id)
    if (b) {
      const clarify = b.project.stages.find((s) => s.id === 'clarify')
      if (clarify && clarify.status !== 'completed') {
        clarify.status = 'completed'
        const next = b.project.stages.find((s) => s.id === 'literature')
        if (next && next.status === 'not_started') next.status = 'in_progress'
        if (findPapers) b.automaticSearchRequested = true
      }
    }
    return pause(undefined, 100)
  },
  verifyEvidence: async (id: string, evidenceId: string, status: 'verified' | 'rejected' | 'unchecked') => {
    const e = find(id)?.evidence.find((x) => x.id === evidenceId)
    if (e) e.verification = status
    return pause(undefined, 80)
  },
  saveNote: async (id: string, paperId: string, note: string) => { const p = find(id)?.papers.find((x) => x.id === paperId); if (p) p.note = note; return pause(undefined, 80) },
  removePaper: async (id: string, paperId: string) => { const b = find(id); if (b) b.papers = b.papers.filter((p) => p.id !== paperId); return pause(undefined, 80) },
  renameProject: async (id: string, title: string) => { const b = find(id); if (b) b.project.title = title; return pause(undefined, 80) },
  deleteProject: async (id: string) => { store().delete(id); return pause(undefined, 80) },

  /** Canned answers, clearly labelled: no model is running in sample mode. */
  askAgent: async (bundle: ProjectBundle, intent: string, clarifying: boolean): Promise<{ message: ChatMessage; tab?: string; reload?: boolean }> => {
    const msg = (text: string, options?: string[]): ChatMessage => ({ id: `a${Date.now()}`, role: 'agent', text, options })
    const b = find(bundle.project.id)
    if (clarifying && intent === 'help') {
      if (b) {
        const target = b.profile.find((f) => f.key === 'target')
        if (target && !target.value) { target.value = 'University undergraduates'; target.status = 'tentative'; target.source = 'ai' }
        reviewed.delete(b.project.id)
      }
      return pause({ message: msg('Sample data: your answer is kept until the page is reloaded. What would show you that learning improved?', ['Test scores', 'Retention over time', 'I don’t know yet']), reload: true })
    }
    switch (intent) {
      case 'papers': return pause({ message: msg('Sample data: this is where papers are searched on OpenAlex. The papers shown are fictional examples.'), tab: 'papers' })
      case 'compare': return pause({ message: msg('Sample data: the papers have been compared. An empty cell means the paper does not report that information.'), tab: 'matrix' })
      case 'gaps': return pause({ message: msg('Sample data: these potential gaps are fictional examples. Check the supporting quotes for each gap.'), tab: 'gaps' })
      case 'directions': return pause({ message: msg('Sample data: these are example research directions and have not been scored.'), tab: 'directions' })
      default: return pause({ message: msg('Sample data: I can find papers, compare them, find research gaps or suggest research directions. What would you like to do next?', ['Find papers', 'Compare methods', 'Show research gaps', 'Suggest directions']) })
    }
  },
}
