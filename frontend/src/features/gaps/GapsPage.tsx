import { useEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import clsx from 'clsx'
import {
  ArrowLeft, ArrowRight, CircleAlert, CircleCheck, CircleDashed, CircleX, Compass, Search, Target,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useBundle } from '@/store/project'
import type { Gap, GapEvidenceLink, GapStatus, VerificationCheck } from '@/types'
import { GAP_STATUS, formatDateTime } from '@/lib/labels'
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui'
import { GapStatusBadge, VerificationBadge } from '@/components/badges'

const FILTERS: (GapStatus | 'all')[] = ['all', 'evidence_supported', 'needs_verification', 'candidate', 'refuted']

export function GapsPage() {
  const b = useBundle()
  const [params, setParams] = useSearchParams()
  const status = (params.get('status') as GapStatus | null) ?? 'all'
  const list = b.gaps.filter((g) => status === 'all' || g.status === status)
  const selectedId = params.get('gap')
  const selected = b.gaps.find((g) => g.id === selectedId)
  const detailRef = useRef<HTMLDivElement>(null)

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k) }
    setParams(next)
  }

  // Desktop: always show a detail. Pick the first visible gap if none (or a filtered-out one) is chosen.
  const detail = selected ?? list[0]
  useEffect(() => { if (selected) detailRef.current?.focus({ preventScroll: true }) }, [selected])

  if (b.gaps.length === 0) {
    return (
      <div className="max-w-5xl">
        <PageHeader eyebrow="Step 5 · Gaps" title="Research gaps" />
        <EmptyState icon={Target} title="No gaps yet">
          Gaps are generated after papers are analysed. Each one will cite the quotes it rests on.
        </EmptyState>
      </div>
    )
  }

  return (
    <div className="max-w-7xl">
      <PageHeader eyebrow={status === 'needs_verification' ? 'Step 6 · Validate' : 'Step 5 · Gaps'} title="Research gaps">
        Each gap is a claim built from quotes. It is checked against counter-evidence before it can support a direction.
      </PageHeader>

      <div role="group" aria-label="Filter by status" className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const n = f === 'all' ? b.gaps.length : b.gaps.filter((g) => g.status === f).length
          if (f !== 'all' && n === 0) return null
          return (
            <button key={f} type="button" aria-pressed={status === f} onClick={() => set({ status: f === 'all' ? null : f })}
              className={clsx('h-9 rounded-full border px-3 text-sm font-medium transition-colors duration-150',
                status === f ? 'border-brand bg-brand text-white' : 'border-line-strong bg-surface text-ink-soft hover:text-ink')}>
              {f === 'all' ? 'All' : GAP_STATUS[f].label} <span className="tabular opacity-80">{n}</span>
            </button>
          )
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        {/* On mobile the list hides once a gap is opened, giving the detail the full width. */}
        <ul className={clsx('stagger space-y-2', selected && 'hidden lg:block')} aria-label="Gaps">
          {list.map((g) => {
            const isOpen = detail?.id === g.id
            return (
              <li key={g.id}>
                <button type="button" onClick={() => set({ gap: g.id })} aria-current={isOpen ? 'true' : undefined}
                  className={clsx('w-full rounded-lg border bg-surface p-3.5 text-left transition-colors duration-150',
                    isOpen ? 'border-brand ring-1 ring-brand' : 'border-line hover:border-line-strong',
                    g.status === 'refuted' && 'opacity-80')}>
                  <div className="mb-1.5 flex flex-wrap gap-1.5"><GapStatusBadge status={g.status} /><Badge>{g.type}</Badge></div>
                  <p className={clsx('font-medium leading-snug', g.status === 'refuted' && 'line-through decoration-ink-faint')}>{g.title}</p>
                  <p className="mt-1 text-xs text-ink-faint">
                    {g.links.length} evidence links · {g.checks.filter((c) => c.result === 'pass').length}/{g.checks.length} checks passed
                  </p>
                </button>
              </li>
            )
          })}
          {list.length === 0 && <li className="text-sm text-ink-soft">No gaps with this status.</li>}
        </ul>

        {detail && (
          <div ref={detailRef} tabIndex={-1} className={clsx('outline-none', !selected && 'hidden lg:block')}>
            {selected && (
              <button type="button" onClick={() => set({ gap: null })}
                className="mb-3 inline-flex h-10 items-center gap-1 text-sm font-medium text-ink-soft hover:text-ink lg:hidden">
                <ArrowLeft aria-hidden size={16} /> All gaps
              </button>
            )}
            <GapDetail gap={detail} />
          </div>
        )}
      </div>
    </div>
  )
}

function GapDetail({ gap }: { gap: Gap }) {
  const b = useBundle()
  const direction = b.directions.find((d) => d.gapId === gap.id)
  const groups: { rel: GapEvidenceLink['relation']; title: string }[] = [
    { rel: 'supporting', title: 'Supporting evidence' },
    { rel: 'contradicting', title: 'Contradicting evidence' },
    { rel: 'contextual', title: 'Context' },
  ]

  return (
    <article aria-labelledby="gap-title" className="space-y-5">
      <Card className="p-5">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <GapStatusBadge status={gap.status} /><Badge>{gap.type}</Badge>
          <span className="ml-auto text-xs text-ink-faint">Updated <time dateTime={gap.updatedAt}>{formatDateTime(gap.updatedAt)}</time></span>
        </div>
        <h2 id="gap-title" className="text-xl">{gap.title}</h2>
        <p className="mt-2 leading-relaxed">{gap.description}</p>
        {gap.status === 'refuted' && (
          <p className="mt-3 flex gap-2 rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">
            <CircleX aria-hidden size={16} className="mt-0.5 shrink-0" />
            This claim was withdrawn after counter-evidence was found. It is kept here for transparency.
          </p>
        )}
        <div className="mt-4 rounded-md bg-sunken px-3 py-2.5">
          <p className="text-xs font-semibold text-ink-soft">Why the system concluded this</p>
          <p className="mt-0.5 text-sm leading-relaxed">{gap.reasoning}</p>
        </div>
      </Card>

      <section aria-labelledby="ev-h">
        <h3 id="ev-h" className="mb-2">Evidence</h3>
        <div className="space-y-4">
          {groups.map(({ rel, title }) => {
            const links = gap.links.filter((l) => l.relation === rel)
            if (!links.length) return null
            return (
              <div key={rel}>
                <p className="eyebrow mb-1.5">{title} <span className="tabular">({links.length})</span></p>
                <ul className="space-y-2">
                  {links.map((l) => {
                    const ev = b.evidence.find((e) => e.id === l.evidenceId)
                    const paper = ev && b.papers.find((p) => p.id === ev.paperId)
                    return (
                      <li key={l.evidenceId} className={clsx('rounded-lg border border-line border-l-4 bg-surface px-4 py-3', {
                        'border-l-ok': rel === 'supporting', 'border-l-bad': rel === 'contradicting', 'border-l-line-strong': rel === 'contextual',
                      })}>
                        <div className="mb-1.5 flex flex-wrap gap-1.5">
                          {l.claimKind === 'explicit_limitation'
                            ? <Badge tone="ok" title="The authors state this themselves.">Author statement</Badge>
                            : <Badge tone="info" title="The system drew this conclusion; the authors did not say it.">System inference</Badge>}
                          {ev && <VerificationBadge status={ev.verification} />}
                        </div>
                        {ev && <blockquote className="font-serif text-[1.0625rem] leading-relaxed">“{ev.quote}”</blockquote>}
                        <p className="mt-1.5 text-sm text-ink-soft">{l.explanation}</p>
                        {paper && (
                          <p className="mt-1.5 text-xs">
                            <Link to={`../papers/${paper.id}`} relative="path">{paper.title}</Link>
                            {ev?.location && <span className="text-ink-faint"> · {ev.location}</span>}
                          </p>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          })}
        </div>
      </section>

      <div className="grid gap-5 xl:grid-cols-2">
        <section aria-labelledby="chk-h">
          <h3 id="chk-h" className="mb-2">Verification checks</h3>
          <Card>
            <ul className="divide-y divide-line">
              {gap.checks.map((c) => <CheckRow key={c.id} check={c} />)}
            </ul>
          </Card>
          <p className="mt-2 text-xs text-ink-faint">
            Search rounds used: <span className="tabular">{gap.iterations.used} of {gap.iterations.max}</span>
          </p>
        </section>

        <section aria-labelledby="cs-h">
          <h3 id="cs-h" className="mb-2">Counter-evidence searches</h3>
          <Card>
            <ul className="divide-y divide-line">
              {gap.counterSearches.map((s) => (
                <li key={s.query} className="px-4 py-3">
                  <p className="flex gap-2 font-mono text-xs"><Search aria-hidden size={14} className="shrink-0 text-ink-faint" />{s.query}</p>
                  <p className="mt-1 pl-6 text-xs text-ink-soft">
                    {s.source} · <span className="tabular">{s.resultsReviewed}</span> reviewed ·{' '}
                    <span className={clsx('tabular', s.relevantFound > 0 && 'font-semibold text-ink')}>{s.relevantFound} relevant</span>
                  </p>
                </li>
              ))}
            </ul>
          </Card>
          {gap.knownLimitations.length > 0 && (
            <>
              <h4 className="mb-1.5 mt-4 text-sm font-semibold">What this check did not cover</h4>
              <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
                {gap.knownLimitations.map((k) => <li key={k}>{k}</li>)}
              </ul>
            </>
          )}
        </section>
      </div>

      {gap.questions.length > 0 && (
        <Card className="p-5">
          <h3 className="flex items-center gap-1.5"><Target aria-hidden size={18} /> Research question this opens</h3>
          {gap.questions.map((q) => <p key={q} className="mt-2 font-serif text-lg">{q}</p>)}
          {direction && (
            <Link to={`../directions#${direction.id}`} relative="path" className="mt-3 inline-flex items-center gap-1 text-sm font-medium">
              <Compass aria-hidden size={15} /> See the proposed direction <ArrowRight aria-hidden size={14} />
            </Link>
          )}
        </Card>
      )}
    </article>
  )
}

const CHECK: Record<VerificationCheck['result'], { icon: LucideIcon; cls: string; label: string }> = {
  pass: { icon: CircleCheck, cls: 'text-ok', label: 'Passed' },
  warn: { icon: CircleAlert, cls: 'text-warn', label: 'Warning' },
  fail: { icon: CircleX, cls: 'text-bad', label: 'Failed' },
  pending: { icon: CircleDashed, cls: 'text-ink-faint', label: 'Not run yet' },
}

function CheckRow({ check }: { check: VerificationCheck }) {
  const c = CHECK[check.result]
  return (
    <li className="flex gap-3 px-4 py-3">
      <c.icon aria-hidden size={18} className={clsx('mt-0.5 shrink-0', c.cls)} />
      <div>
        <p className="text-sm font-medium">{check.label} <span className={clsx('text-xs font-semibold', c.cls)}>· {c.label}</span></p>
        <p className="text-sm text-ink-soft">{check.detail}</p>
      </div>
    </li>
  )
}
