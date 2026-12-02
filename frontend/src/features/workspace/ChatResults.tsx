import { History, Lightbulb, Search, Table2 } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { useProject } from '@/store/project'
import { ActivityPanel } from './ActivityPanel'
import { DirectionsPanel } from './DirectionsPanel'
import { GapsPanel } from './GapsPanel'
import { MatrixPanel } from './MatrixPanel'

export const RESEARCH_TOOLS = [
  { id: 'matrix', label: 'Compare', icon: Table2 },
  { id: 'gaps', label: 'Gaps', icon: Search },
  { id: 'directions', label: 'Directions', icon: Lightbulb },
  { id: 'activity', label: 'Activity', icon: History },
] as const

export function ChatResults({ tab, onAsk, onNavigate, onGapSelected }: {
  tab: typeof RESEARCH_TOOLS[number]['id']
  onAsk: (text: string, verificationGapId?: string, target?: ResultsTab) => void | Promise<void>
  onNavigate: (tab: ResultsTab) => void
  onGapSelected?: (id: string | undefined) => void
}) {
  const { bundle } = useProject()
  // The hand-off to Gaps runs the gap search the first time; afterwards it only opens the saved gaps.
  const toGaps = () => bundle?.gaps.length ? onNavigate('gaps') : void onAsk('Show research gaps', undefined, 'gaps')
  return <div className="min-w-0">
    {tab === 'matrix' && <MatrixPanel compact wide={false} onAsk={onAsk} onNext={toGaps} />}
    {tab === 'gaps' && <GapsPanel compact wide={false} onAsk={onAsk} onGapSelected={onGapSelected} onNavigate={onNavigate} />}
    {tab === 'directions' && <DirectionsPanel compact onNavigate={onNavigate} />}
    {tab === 'activity' && <ActivityPanel />}
  </div>
}
