import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, ClipboardList, FileText, History, Lightbulb, Maximize2, Minimize2, PanelRightClose, Search, Sparkles, Table2, Telescope } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ResultsTab } from '@/api/client'
import { useProject } from '@/store/project'
import type { ProjectBundle } from '@/types'
import { ActivityPanel } from './ActivityPanel'
import { DirectionsPanel } from './DirectionsPanel'
import { GapsPanel } from './GapsPanel'
import { MatrixPanel } from './MatrixPanel'
import { PapersPanel } from './PapersPanel'
import { ProfilePanel } from './ProfilePanel'
import { Stat, StatRow } from './shared'

export const TABS: { id: ResultsTab; label: string; icon: LucideIcon; ask?: string }[] = [
  { id: 'profile', label: 'Profile', icon: ClipboardList, ask: 'Help me clarify my idea' },
  { id: 'papers', label: 'Papers', icon: FileText, ask: 'Find papers' },
  { id: 'matrix', label: 'Compare', icon: Table2, ask: 'Compare methods' },
  { id: 'gaps', label: 'Gaps', icon: Search, ask: 'Show research gaps' },
  { id: 'directions', label: 'Directions', icon: Lightbulb, ask: 'Suggest directions' },
  { id: 'activity', label: 'Activity', icon: History },
]

/**
 * The right-hand sheet. `wide` hides the chat and gives this sheet the whole width, which is what lets the matrix and
 * the gap list show their details side by side instead of one under the other.
 */
export function ResultsPanel({ tab, onTab, onAsk, wide = false, onToggleWide, onHide, onResize }: {
  tab: ResultsTab; onTab: (t: ResultsTab) => void; onAsk: (text: string, verificationGapId?: string) => void; wide?: boolean; onToggleWide?: () => void; onHide?: () => void; onResize?: (delta: number) => void
}) {
  const { bundle } = useProject()
  const layoutMenu = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (layoutMenu.current && !layoutMenu.current.contains(event.target as Node)) layoutMenu.current.open = false
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [])
  if (!bundle) return null
  const counts = countsOf(bundle)
  // The profile always has its (possibly empty) fields to show once a session exists
  const isEmpty = tab === 'matrix' || tab === 'gaps' ? false : tab === 'profile' ? bundle.profile.length === 0 : counts[tab] === 0
  const index = TABS.findIndex((t) => t.id === tab)
  const current = TABS[index]

  return (
    <div className="research-results isolate flex h-full min-h-0 flex-col">
      <div className="relative z-30 flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface/80 px-4 pt-2 backdrop-blur">
        <p className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-ink-faint">Results</p>
        <div className="flex items-center gap-1">
        {onResize && <details ref={layoutMenu} className="relative hidden lg:block"
          onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
          <summary className="flex h-8 cursor-pointer list-none items-center gap-1 rounded-full px-2 text-xs font-medium text-ink-soft hover:bg-sunken hover:text-brand [&::-webkit-details-marker]:hidden">Layout<ChevronDown aria-hidden size={13} /></summary>
          <div className="absolute right-0 top-full z-40 mt-1 w-48 rounded-xl border border-line bg-surface p-1 shadow-xl">
          <button type="button" onClick={() => onResize(-2)} aria-label="More results space" title="More results space"
            className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-ink-soft hover:bg-sunken hover:text-brand"><ChevronLeft aria-hidden size={14} />More results space</button>
          <button type="button" onClick={() => onResize(2)} aria-label="More chat space" title="More chat space"
            className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-ink-soft hover:bg-sunken hover:text-brand"><ChevronRight aria-hidden size={14} />More chat space</button>
          </div>
        </details>}
        {onToggleWide && (
          <button type="button" onClick={onToggleWide} aria-pressed={wide} title={wide ? 'Show the chat again' : 'Give the results the whole width'}
            className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-ink-soft transition-colors hover:bg-sunken hover:text-brand max-lg:hidden">
            {wide ? <Minimize2 aria-hidden size={13} /> : <Maximize2 aria-hidden size={13} />}
            {wide ? 'Show chat' : 'Expand'}
          </button>
        )}
        {onHide && <button type="button" onClick={onHide} aria-label="Hide results" title="Hide results" aria-controls="project-results" aria-expanded={true}
          className="hidden size-8 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sunken hover:text-brand lg:inline-flex">
          <PanelRightClose aria-hidden size={15} />
        </button>}
        </div>
      </div>
      <div role="tablist" aria-label="Results" className="relative grid shrink-0 grid-cols-6 border-b border-line bg-surface/80 backdrop-blur">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls="results-body"
            onClick={() => onTab(t.id)}
            className={clsx('group flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[0.7rem] transition-colors 2xl:flex-row 2xl:gap-1.5 2xl:text-sm',
              wide && 'lg:flex-row lg:gap-1.5 lg:text-sm',
              tab === t.id ? 'font-semibold text-brand' : 'text-ink-soft hover:text-ink')}>
            <t.icon aria-hidden size={16} className="transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:rotate-[-6deg]" />
            <span className="flex items-center gap-1">
              {t.label}
              {counts[t.id] > 0 && <span className="tabular rounded-full bg-brand-soft px-1.5 text-[0.7rem] text-brand">{counts[t.id]}</span>}
            </span>
          </button>
        ))}
        <span aria-hidden className="bg-brand absolute bottom-0 left-0 h-[3px] w-1/6 rounded-full transition-transform duration-500 [transition-timing-function:var(--ease-out)]"
          style={{ transform: `translateX(${index * 100}%)` }} />
      </div>

      <div id="results-body" role="tabpanel" aria-labelledby={`tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-6">
        {isEmpty ? (
          <div className="page-enter mx-auto mt-16 flex max-w-sm flex-col items-center text-center">
            <span className="bg-brand flex size-16 items-center justify-center rounded-full text-white [animation:float_5s_ease-in-out_infinite]">
              <Telescope aria-hidden size={28} />
            </span>
            <p className="mt-5 font-display text-2xl">Nothing here yet</p>
            <p className="mt-1 text-sm text-ink-soft">Ask the AI in the chat and the results will show up here.</p>
            {current.ask && (
              <button type="button" onClick={() => onAsk(current.ask!)}
                className="btn-aurora mt-5 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold">
                {current.ask}
              </button>
            )}
          </div>
        ) : (
          <div key={tab}>
            {tab === 'profile' && <><ProfileStats /><ProfilePanel onAsk={onAsk} /></>}
            {tab === 'papers' && <PapersPanel onAsk={onAsk} />}
            {tab === 'matrix' && <MatrixPanel wide={wide} onAsk={onAsk} onNext={() => onTab('gaps')} />}
            {tab === 'gaps' && <GapsPanel wide={wide} onAsk={onAsk} />}
            {tab === 'directions' && <DirectionsPanel />}
            {tab === 'activity' && <><ActivityStats /><ActivityPanel /></>}
          </div>
        )}
      </div>
    </div>
  )
}

/** How much each results tab holds; the sidebar shows the same numbers. */
export function countsOf(bundle: ProjectBundle): Record<ResultsTab, number> {
  return {
    overview: 0, profile: bundle.profile.filter((f) => f.value).length, papers: bundle.papers.length, matrix: bundle.analyses.length,
    gaps: bundle.gaps.length, directions: bundle.directions.length, evidence: bundle.evidence.length, activity: bundle.history.length,
  }
}

function ProfileStats() {
  const { bundle } = useProject()
  const fields = bundle!.profile
  const filled = fields.filter((f) => f.value).length
  return (
    <StatRow>
      <Stat icon={ClipboardList} tone="brand" label="Details filled in" value={`${filled}/${fields.length}`} />
      <Stat icon={CheckCircle2} label="Confirmed" value={fields.filter((f) => f.status === 'confirmed').length} tone="ok" hint="By you" />
      <Stat icon={Sparkles} label="Suggested by AI" value={fields.filter((f) => f.status === 'inferred' || f.status === 'tentative').length} tone="warn" hint="Check these" />
      <Stat icon={CircleAlert} label="Missing" value={fields.length - filled} tone="bad" />
    </StatRow>
  )
}

function ActivityStats() {
  const { bundle } = useProject()
  const h = bundle!.history
  return (
    <StatRow>
      <Stat label="Events" value={h.length} />
      <Stat label="By you" value={h.filter((e) => e.actor === 'user').length} tone="brand" />
      <Stat label="By the AI" value={h.filter((e) => e.actor === 'ai').length} />
      <Stat label="By the system" value={h.filter((e) => e.actor === 'system').length} />
    </StatRow>
  )
}
