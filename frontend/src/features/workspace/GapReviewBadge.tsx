import { useState } from 'react'
import { describeError, reviewGap } from '@/api/client'
import { GapStatusBadge } from '@/components/badges'
import { GAP_STATUS } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { Gap } from '@/types'

type ReviewStatus = Parameters<typeof reviewGap>[2]

export function useGapReview() {
  const { bundle, thinking, refresh } = useProject()
  const [savingReview, setSavingReview] = useState(false)
  const [reviewError, setReviewError] = useState('')
  const disabled = thinking || savingReview
  const onReview = async (gapId: string, status: ReviewStatus) => {
    if (disabled) return
    setSavingReview(true)
    setReviewError('')
    try {
      await reviewGap(bundle!.project.id, gapId, status)
      await refresh()
    } catch (error) {
      setReviewError(describeError(error))
    } finally {
      setSavingReview(false)
    }
  }
  return { disabled, onReview, savingReview, reviewError }
}

export function GapReviewBadge({ gap, disabled, onReview }: {
  gap: Gap; disabled: boolean; onReview: (gapId: string, status: ReviewStatus) => Promise<void>
}) {
  return <span className="relative z-10 inline-flex rounded-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand">
    <span aria-hidden><GapStatusBadge status={gap.status} editable /></span>
    <select aria-label={`Review status for ${gap.title}`} title="Change review status"
      value={gap.status} disabled={disabled}
      onChange={(event) => void onReview(gap.id, event.target.value as ReviewStatus)}
      className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-wait">
      {gap.status === 'candidate' && <option value="candidate" disabled>{GAP_STATUS.candidate.label}</option>}
      <option value="needs_verification">{GAP_STATUS.needs_verification.label}</option>
      <option value="evidence_supported">{GAP_STATUS.evidence_supported.label}</option>
      <option value="refuted">{GAP_STATUS.refuted.label}</option>
    </select>
  </span>
}
