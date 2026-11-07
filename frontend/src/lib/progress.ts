import type { ProjectSummary, StageId, StageState } from '@/types'
import { STAGES } from '@/lib/labels'

/** The six steps of the journey (everything after "idea", which is done once a project exists). */
export const JOURNEY: StageId[] = ['clarify', 'literature', 'understand', 'gaps', 'validate', 'direction']

export function stageLabel(id: StageId): string {
  return STAGES.find((s) => s.id === id)?.label ?? id
}

export interface Progress { done: number; total: number; percent: number; current: StageState | null; finished: boolean }

export function progressOf(p: ProjectSummary): Progress {
  const steps = JOURNEY.map((id) => p.stages.find((s) => s.id === id) ?? { id, status: 'not_started' as const })
  const done = steps.filter((s) => s.status === 'completed').length
  const current = steps.find((s) => s.status !== 'completed') ?? null
  return { done, total: steps.length, percent: Math.round((done / steps.length) * 100), current, finished: done === steps.length }
}

/** The stepper's items for a project summary, in journey order. */
export function stepperItems(p: ProjectSummary) {
  const facts: Partial<Record<StageId, string>> = {
    literature: p.paperCount > 0 ? `${p.paperCount} ${p.paperCount === 1 ? 'paper' : 'papers'}` : undefined,
    gaps: p.gapCount > 0 ? `${p.gapCount} ${p.gapCount === 1 ? 'gap' : 'gaps'}` : undefined,
  }
  return JOURNEY.map((id) => ({ id, label: stageLabel(id), status: p.stages.find((s) => s.id === id)?.status ?? ('not_started' as const), note: facts[id] }))
}
