import type { ResultsTab } from '@/api/client'

export const DOCK_TABS: ResultsTab[] = ['profile', 'papers', 'matrix', 'gaps', 'directions', 'activity']
export interface ToolTabs { tabs: ResultsTab[]; active: ResultsTab | null }
export const emptyDock = (): ToolTabs => ({ tabs: [], active: null })

export function readDock(key: string): ToolTabs {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null')
    // Keep open tabs from the previous movable layout, but discard all positions and sizes.
    const saved = raw?.tabs ?? ['left', 'right', 'bottom'].flatMap((zone) => Array.isArray(raw?.groups?.[zone]) ? raw.groups[zone] : [])
    if (!Array.isArray(saved)) return emptyDock()
    const tabs = [...new Set(saved.filter((tab): tab is ResultsTab => DOCK_TABS.includes(tab)))]
    const active = typeof raw?.active === 'string' ? raw.active : raw?.active?.right ?? raw?.active?.left ?? raw?.active?.bottom
    return { tabs, active: tabs.includes(active) ? active : tabs[0] ?? null }
  } catch { return emptyDock() }
}
