/**
 * Data access for the UI. Currently serves the mock bundle from `mock-data.ts`
 * with a short artificial delay so loading states are exercised.
 * Swap these functions for real REST calls; keep the return types.
 */
import type { ProjectBundle, ProjectSummary } from '@/types'
import { demoBundle, projectSummaries } from './mock-data'

const LATENCY_MS = 300
const delay = <T,>(value: T) => new Promise<T>((r) => setTimeout(() => r(value), LATENCY_MS))

export function listProjects(): Promise<ProjectSummary[]> {
  return delay(structuredClone(projectSummaries))
}

export function getProject(id: string): Promise<ProjectBundle | null> {
  if (id === demoBundle.project.id) return delay(structuredClone(demoBundle))
  const summary = projectSummaries.find((p) => p.id === id)
  if (!summary) return delay(null)
  // Projects without generated content yet: same shape, empty collections.
  return delay(structuredClone({
    project: summary, profile: [], messages: [], papers: [], analyses: [], evidence: [],
    gaps: [], directions: [], history: [],
    searchScope: { sources: [], queries: [], ranAt: summary.updatedAt, totalRetrieved: 0 },
  }))
}
