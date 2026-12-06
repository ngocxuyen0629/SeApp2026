import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Bot, Cog, User } from 'lucide-react'
import { getAgentSteps, listAgentRuns, type AgentRun, type AgentStep } from '@/api/client'
import type { LucideIcon } from 'lucide-react'
import { STAGES, formatDateTime } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { HistoryEvent } from '@/types'

const ACTOR: Record<HistoryEvent['actor'], { label: string; icon: LucideIcon }> = {
  user: { label: 'You', icon: User },
  ai: { label: 'AI', icon: Bot },
  system: { label: 'System', icon: Cog },
}

const RUN_TONE: Record<string, string> = { COMPLETED: 'bg-ok-bg text-ok', FAILED: 'bg-bad-bg text-bad', RUNNING: 'bg-info-bg text-info', WAITING_FOR_USER: 'bg-warn-bg text-warn' }
/** Plain words for the AI run codes the server stores; anything else is shown in sentence case. */
const RUN_WORDS: Record<string, string> = {
  GAP_DISCOVERY: 'Gap search', GAP_VERIFICATION: 'Gap validation',
  PENDING: 'Waiting to start', RUNNING: 'Running', COMPLETED: 'Finished', FAILED: 'Failed', CANCELLED: 'Cancelled',
  WAITING_FOR_USER: 'Waiting for you', CALL_AI: 'Asking the AI',
}
const words = (t: string) => {
  const known = RUN_WORDS[t] ?? RUN_WORDS[t.toUpperCase()]
  if (known) return known
  const text = t.replace(/_/g, ' ').trim().toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The AI's own runs on this project (what it was asked to do, how far it got), shown above the event timeline. */
function RunSteps({ projectId, runId }: { projectId: string; runId: string }) {
  const [steps, setSteps] = useState<AgentStep[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    getAgentSteps(projectId, runId).then((s) => { if (live) setSteps(s) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [projectId, runId])
  if (failed) return <p role="alert" className="mt-2 text-xs text-bad">The steps could not be loaded.</p>
  if (!steps) return <p role="status" className="mt-2 text-xs text-ink-faint">Loading steps…</p>
  if (steps.length === 0) return <p className="mt-2 text-xs text-ink-faint">No steps were recorded for this run.</p>
  return (
    <ol className="mt-2 space-y-1 border-t border-line pt-2">
      {steps.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center gap-x-2 text-xs text-ink-soft">
          <span className="tabular w-4 text-ink-faint">{s.order}</span>
          <span>{words(s.name)}</span>
          <span className={clsx('rounded px-1.5 py-px text-[0.65rem]', RUN_TONE[s.status] ?? 'bg-sunken text-ink-soft')}>{words(s.status)}</span>
          {s.ms !== null && <span className="tabular text-ink-faint">{s.ms} ms</span>}
          {s.error && <span className="basis-full pl-6 text-bad">{s.error}</span>}
        </li>
      ))}
    </ol>
  )
}

function AgentRuns({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const [runs, setRuns] = useState<AgentRun[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [opened, setOpened] = useState<Set<string>>(new Set())
  useEffect(() => {
    let live = true
    setFailed(false)
    listAgentRuns(projectId).then((r) => { if (live) setRuns(r) }).catch(() => { if (live) { setRuns([]); setFailed(true) } })
    return () => { live = false }
  }, [projectId, refreshKey])
  if (!runs || (runs.length === 0 && !failed)) return null
  return (
    <details aria-label="Technical log" className="mb-4 rounded-xl border border-line bg-surface p-3">
      <summary className="cursor-pointer font-sans text-sm font-semibold tracking-normal text-ink">
        Technical log <span className="tabular font-normal text-ink-faint">· {runs.length} AI {runs.length === 1 ? 'run' : 'runs'}</span>
      </summary>
      {failed && <p role="alert" className="mt-2 text-xs text-bad">The AI run list could not be loaded.</p>}
      <ul className="mt-2 space-y-2">
        {runs.map((r) => (
          <li key={r.id} className="rounded-xl border border-line bg-canvas p-3">
            <p className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">{words(r.workflow)}</span>
              <span className={clsx('rounded-md px-2 py-0.5 text-[0.68rem]', RUN_TONE[r.status] ?? 'bg-sunken text-ink-soft')}>{words(r.status)}</span>
            </p>
            <p className="tabular mt-1 flex flex-wrap items-center gap-x-3 text-xs text-ink-faint">
              {r.step && <span>Last step: {words(r.step)}</span>}
              <span>{r.iterations} of {r.maxIterations} attempts used</span>
              {r.startedAt && <time dateTime={r.startedAt}>{formatDateTime(r.startedAt)}</time>}
            </p>
            {(r.error || r.stopReason) && <p className="mt-1 text-xs text-ink-soft">{r.error ?? words(r.stopReason!)}</p>}
            <details className="mt-1.5" onToggle={(e) => { if (e.currentTarget.open) setOpened((o) => new Set(o).add(r.id)) }}>
              <summary className="cursor-pointer text-xs font-medium text-brand">Show steps</summary>
              {opened.has(r.id) && <RunSteps projectId={projectId} runId={r.id} />}
            </details>
          </li>
        ))}
      </ul>
    </details>
  )
}

/** What happened in this project and who did it, newest first. */
export function ActivityPanel() {
  const { bundle } = useProject()
  const events = [...(bundle?.history ?? [])].sort((a, b) => b.at.localeCompare(a.at))
  return (
    <>
    {bundle && <AgentRuns projectId={bundle.project.id} refreshKey={bundle.history.length} />}
    <ol aria-label="Project activity" className="relative space-y-3 border-l border-line-strong pl-5">
      {events.map((e) => {
        const actor = ACTOR[e.actor]
        // Events the server did not tie to a step show no step label rather than a guessed one
        const stage = e.stage ? STAGES.find((s) => s.id === e.stage)?.label : undefined
        return (
          <li key={e.id} className="relative">
            <span aria-hidden className={`absolute -left-[1.85rem] top-3.5 flex size-5 items-center justify-center rounded-full border-2 border-surface ${e.actor === 'ai' ? 'bg-lilac text-white' : e.actor === 'user' ? 'bg-brand text-white' : 'bg-ink-faint text-white'}`}>
              <actor.icon size={10} />
            </span>
            <div className="rounded-xl border border-line bg-surface p-3.5">
              <p className="tabular flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 font-mono text-[0.68rem] text-ink-faint">
                <span>{actor.label}{stage ? ` · ${stage}` : ''}</span>
                <time dateTime={e.at}>{formatDateTime(e.at)}</time>
              </p>
              <p className="mt-1 text-sm font-medium leading-snug text-ink">{e.title}</p>
              {e.detail && <p className="mt-0.5 text-sm text-ink-soft">{e.detail}</p>}
            </div>
          </li>
        )
      })}
    </ol>
    </>
  )
}
