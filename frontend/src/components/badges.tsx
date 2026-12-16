import { BookOpen, BookOpenText, ChevronDown, Circle, CircleAlert, CircleCheck, CircleDot, CircleX, FileText, Quote } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { Evidence, ExtractionLevel, GapStatus, Paper, StageStatus } from '@/types'
import { GAP_STATUS, LEVEL, READ, STAGE_STATUS, VERIFICATION } from '@/lib/labels'
import { Badge } from './ui'

export function LevelBadge({ level, short }: { level: ExtractionLevel; short?: boolean }) {
  const l = LEVEL[level]
  return <Badge tone={l.tone} icon={FileText} title={l.note}>{short ? l.short : l.label}</Badge>
}

const READ_ICON: Record<Paper['readStatus'], LucideIcon> = { unread: Circle, reading: BookOpen, read: BookOpenText }
export function ReadBadge({ status }: { status: Paper['readStatus'] }) {
  return <Badge tone={READ[status].tone} icon={READ_ICON[status]}>{READ[status].label}</Badge>
}

export function VerificationBadge({ status }: { status: Evidence['verification'] }) {
  const v = VERIFICATION[status]
  return <Badge tone={v.tone} icon={Quote} title={v.note}>{v.label}</Badge>
}

const GAP_ICON: Record<GapStatus, LucideIcon> = {
  evidence_supported: CircleCheck, needs_verification: CircleAlert, candidate: CircleDot, refuted: CircleX,
}
export function GapStatusBadge({ status, editable }: { status: GapStatus; editable?: boolean }) {
  const g = GAP_STATUS[status]
  return <Badge tone={g.tone} icon={GAP_ICON[status]} title={g.note}>
    {g.label}{editable && <ChevronDown aria-hidden size={12} />}
  </Badge>
}

export const STAGE_ICON: Record<StageStatus, LucideIcon> = {
  completed: CircleCheck, needs_review: CircleAlert, in_progress: CircleDot, not_started: Circle,
}
export function StageStatusBadge({ status }: { status: StageStatus }) {
  return <Badge tone={STAGE_STATUS[status].tone} icon={STAGE_ICON[status]}>{STAGE_STATUS[status].label}</Badge>
}
