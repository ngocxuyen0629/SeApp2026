import type { ProjectSummary } from '@/types'

export interface ProjectGroup { key: string; label: string; projects: ProjectSummary[] }

const DAY = 24 * 60 * 60 * 1000

/** Midnight at the start of the local day `date` falls on. */
function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** Which time group an update falls in, by local calendar days. An unreadable date counts as old. */
function ageGroup(updatedAt: string, today: number): 'today' | 'week' | 'month' | 'older' {
  const time = Date.parse(updatedAt)
  if (Number.isNaN(time)) return 'older'
  const days = Math.floor((today - startOfDay(new Date(time))) / DAY)
  return days <= 0 ? 'today' : days < 7 ? 'week' : days < 30 ? 'month' : 'older'
}

const TIME_GROUPS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'Previous 7 days' },
  { key: 'month', label: 'Previous 30 days' },
  { key: 'older', label: 'Older' },
] as const

/**
 * Sidebar sections: pinned projects first (in pin order), then the rest by when they were last updated, newest first.
 * Empty sections are left out.
 */
export function groupProjects(projects: ProjectSummary[], pinned: string[], now = new Date()): ProjectGroup[] {
  const today = startOfDay(now)
  const pinnedProjects = pinned.map((id) => projects.find((p) => p.id === id)).filter((p): p is ProjectSummary => !!p)
  const time = (p: ProjectSummary) => { const t = Date.parse(p.updatedAt); return Number.isNaN(t) ? -Infinity : t }
  const rest = projects.filter((p) => !pinned.includes(p.id)).sort((a, b) => time(b) - time(a))
  const groups: ProjectGroup[] = [{ key: 'pinned', label: 'Pinned', projects: pinnedProjects }]
  for (const g of TIME_GROUPS) groups.push({ ...g, projects: rest.filter((p) => ageGroup(p.updatedAt, today) === g.key) })
  return groups.filter((g) => g.projects.length > 0)
}
