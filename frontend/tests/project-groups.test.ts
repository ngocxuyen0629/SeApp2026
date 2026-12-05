import { describe, expect, it } from 'vitest'
import { groupProjects } from '../src/lib/projectGroups'
import type { ProjectSummary } from '../src/types'

const project = (id: string, updatedAt: string) => ({ id, title: id, updatedAt } as ProjectSummary)
const now = new Date(2026, 11, 3, 15, 0)   // 3 Dec 2026, 15:00 local
const at = (day: number, hour = 9) => new Date(2026, 11, day, hour).toISOString()

describe('groupProjects', () => {
  it('puts pinned projects first in pin order, then the rest newest first by local day', () => {
    const list = [
      project('older', new Date(2026, 9, 1).toISOString()),
      project('today-early', at(3, 1)),
      project('yesterday', at(2)),
      project('week-edge', new Date(2026, 10, 27, 9).toISOString()),   // 27 Nov: 6 days ago
      project('month', new Date(2026, 10, 20).toISOString()),
      project('today-late', at(3, 14)),
      project('pin-b', at(1)),
      project('pin-a', 'not a date'),
      project('bad-date', 'not a date'),
    ]
    const groups = groupProjects(list, ['pin-a', 'pin-b', 'deleted-elsewhere'], now)
    expect(groups.map((g) => [g.label, g.projects.map((p) => p.id)])).toEqual([
      ['Pinned', ['pin-a', 'pin-b']],
      ['Today', ['today-late', 'today-early']],
      ['Previous 7 days', ['yesterday', 'week-edge']],
      ['Previous 30 days', ['month']],
      ['Older', ['older', 'bad-date']],
    ])
  })

  it('leaves out empty sections', () => {
    expect(groupProjects([project('a', at(3))], [], now).map((g) => g.label)).toEqual(['Today'])
    expect(groupProjects([], ['a'], now)).toEqual([])
  })
})
