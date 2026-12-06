import type { ResultsTab } from '@/api/client'
import type { StageId } from '@/types'

/** The research steps' views, in journey order. Clarify comes first and holds the clarifying chat. */
export const STEP_TABS: ResultsTab[] = ['profile', 'papers', 'matrix', 'gaps', 'directions']

/** The views in the tab row: Overview (where the project stands), the step views, then Evidence, which collects the quotes every step produced. */
export const VIEW_TABS: ResultsTab[] = ['overview', ...STEP_TABS, 'evidence']

/** Every view the dock can show: the tab row, then Activity, which sits apart at the end of the toolbar. */
export const DOCK_TABS: ResultsTab[] = [...VIEW_TABS, 'activity']

/** Where each journey step is worked on. Validate is done on the Gaps view; the legacy `idea` stage belongs to Clarify. */
export const STAGE_TAB: Record<StageId, ResultsTab> = {
  idea: 'profile', clarify: 'profile', literature: 'papers', understand: 'matrix', gaps: 'gaps', validate: 'gaps', direction: 'directions',
}
