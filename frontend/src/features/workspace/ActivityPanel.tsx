import { Bot, Cog, User } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { STAGES, formatDateTime } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { HistoryEvent } from '@/types'

const ACTOR: Record<HistoryEvent['actor'], { label: string; icon: LucideIcon }> = {
  user: { label: 'You', icon: User },
  ai: { label: 'AI', icon: Bot },
  system: { label: 'System', icon: Cog },
}

/** What happened in this project and who did it, newest first. */
export function ActivityPanel() {
  const { bundle } = useProject()
  const events = [...(bundle?.history ?? [])].sort((a, b) => b.at.localeCompare(a.at))
  return (
    <ol className="space-y-2">
      {events.map((e) => {
        const actor = ACTOR[e.actor]
        const stage = STAGES.find((s) => s.id === e.stage)?.label
        return (
          <li key={e.id} className="flex gap-3 rounded-2xl border border-line bg-surface p-3.5">
            <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand">
              <actor.icon size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium leading-snug">{e.title}</p>
              {e.detail && <p className="mt-0.5 text-sm text-ink-soft">{e.detail}</p>}
              <p className="tabular mt-1 text-xs text-ink-faint">
                {actor.label}{stage ? ` · ${stage}` : ''} · <time dateTime={e.at}>{formatDateTime(e.at)}</time>
              </p>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
