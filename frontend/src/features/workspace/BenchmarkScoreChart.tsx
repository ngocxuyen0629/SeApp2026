import type { ReactNode } from 'react'
import type { BenchmarkMeasurement } from '@/api/client'

export function formatScore(row: Pick<BenchmarkMeasurement, 'score' | 'unit'>) {
  return row.unit === '%' ? `${row.score}%` : row.unit && row.unit !== 'number' ? `${row.score} ${row.unit}` : row.score
}

export function BenchmarkScoreChart({ rows, source }: {
  rows: BenchmarkMeasurement[]
  source: (row: BenchmarkMeasurement) => ReactNode
}) {
  const values = rows.map((row) => Number(row.score))
  const min = Math.min(0, ...values)
  const max = Math.max(0, ...values)
  const span = max - min || 1
  const zero = -100 * min / span
  return (
    <ul aria-label="Score chart" className="space-y-2 rounded-lg border border-line bg-canvas px-3 py-2">
      {rows.map((row, index) => {
        const value = values[index]
        return (
          <li key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words text-xs font-medium text-ink">{row.model}</span>
            <div className="flex items-center gap-2 text-xs">
              <span className="tabular font-semibold text-ink">{formatScore(row)}</span>
              {source(row)}
            </div>
            <div aria-hidden className="relative col-span-2 h-2.5 rounded-sm bg-sunken">
              <div className="absolute inset-y-0 rounded-sm bg-brand"
                style={{ left: `${zero + Math.min(0, 100 * value / span)}%`, width: `${100 * Math.abs(value) / span}%` }} />
              <div className="absolute inset-y-0 border-l border-ink-soft" style={{ left: `${zero}%` }} />
            </div>
          </li>
        )
      })}
      {min < 0 && <li aria-hidden className="relative h-4 text-xs text-ink-soft"><span className="absolute -translate-x-1/2" style={{ left: `${zero}%` }}>0</span></li>}
    </ul>
  )
}
