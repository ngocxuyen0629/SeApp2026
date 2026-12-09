import type { ProjectBundle, ProjectSummary, StageId, StageState } from '@/types'
import { STAGES } from '@/lib/labels'

/** The six steps of the journey (everything after "idea", which is part of Clarify and not a numbered step). */
export const JOURNEY: StageId[] = ['clarify', 'literature', 'understand', 'gaps', 'validate', 'direction']

export function isClarifying({ profileMeta, project }: ProjectBundle): boolean {
  // Older journeys could be marked done with a draft profile.
  return profileMeta ? profileMeta.status !== 'CLARIFIED'
    : project.stages?.find((s) => s.id === 'clarify')?.status !== 'completed'
}

export function stageLabel(id: StageId): string {
  return STAGES.find((s) => s.id === id)?.label ?? id
}

/** 1-based position of a step in the journey; the legacy `idea` stage counts as step 1 (Clarify). */
export function stepNumber(id: StageId): number {
  return id === 'idea' ? 1 : JOURNEY.indexOf(id) + 1
}

export interface Progress { done: number; total: number; percent: number; current: StageState | null; finished: boolean }

/**
 * Progress of a project from its summary. The current step is the server's (`currentStage`); only when the server
 * names no journey step, or names one that is already done, does the first unfinished step stand in. The percentage
 * uses the server's formula: completed steps / 6.
 */
export function progressOf(p: ProjectSummary): Progress {
  const steps = JOURNEY.map((id) => p.stages.find((s) => s.id === id) ?? { id, status: 'not_started' as const })
  const done = steps.filter((s) => s.status === 'completed').length
  const finished = done === steps.length
  const server = steps.find((s) => s.id === (p.currentStage === 'idea' ? 'clarify' : p.currentStage))
  const current = finished ? null
    : server && server.status !== 'completed' ? server
    : steps.find((s) => s.status !== 'completed') ?? null
  return { done, total: steps.length, percent: Math.round((done / steps.length) * 100), current, finished }
}

/** Short facts shown under a step in the stepper, e.g. "24 papers". Shared by the home cards and the project. */
export function stepNotes(p: Pick<ProjectSummary, 'paperCount' | 'gapCount'>): Partial<Record<StageId, string>> {
  return {
    literature: p.paperCount > 0 ? `${p.paperCount} ${p.paperCount === 1 ? 'paper' : 'papers'}` : undefined,
    gaps: p.gapCount > 0 ? `${p.gapCount} ${p.gapCount === 1 ? 'gap' : 'gaps'}` : undefined,
  }
}

/** The stepper's items for a project summary, in journey order. */
export function stepperItems(p: ProjectSummary) {
  const notes = stepNotes(p)
  return JOURNEY.map((id) => ({ id, label: stageLabel(id), status: p.stages.find((s) => s.id === id)?.status ?? ('not_started' as const), note: notes[id] }))
}
