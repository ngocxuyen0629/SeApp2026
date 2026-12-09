import type { ScoreItem } from '@/types'

const criteria = ['novelty', 'feasibility', 'impact'] as const

export function AiAssessment({ scores }: { scores: Record<typeof criteria[number], ScoreItem | null> }) {
  if (!criteria.some((key) => scores[key] != null)) return null

  return <details className="mt-3 rounded-xl border border-line text-sm leading-relaxed">
    <summary className="cursor-pointer rounded-xl px-4 py-3 font-semibold text-ink-soft hover:bg-sunken focus-visible:outline-2 focus-visible:outline-brand">
      AI assessment (for reference)
    </summary>
    <div className="space-y-3 px-4 pb-3 text-ink-soft">
      <p>AI-generated estimates without a validated scoring rubric. Use the reasoning as a starting point for your own assessment.</p>
      <dl className="space-y-2">
        {criteria.map((key) => <div key={key}>
          <dt className="font-medium capitalize">{key}: {scores[key]?.value == null ? 'Not assessed' : `${scores[key].value}/5`}</dt>
          {scores[key]?.rationale && <dd>{scores[key].rationale}</dd>}
        </div>)}
      </dl>
    </div>
  </details>
}
