import { useState } from 'react'
import clsx from 'clsx'
import { ArrowRight, CheckCircle2, Loader2, Pencil } from 'lucide-react'
import { confirmProfile, describeError, regenerateKeywordsRequest, resolveProfileIssue, setProfileField, type ResultsTab } from '@/api/client'
import { ApiError } from '@/api/http'
import { describeBlocking } from '@/api/mappers'
import { Badge } from '@/components/ui'
import { FIELD_STATUS, PROVENANCE } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { ProfileField } from '@/types'
import { SECTION } from './shared'

const CARD = 'rounded-xl border border-line bg-surface p-4'
const LIST_FIELDS = new Set(['constraints'])
const CORE_FIELDS = new Set(['topic', 'domain', 'research_problem', 'target', 'context'])

/**
 * The problem profile: what is known about the idea, who said it, and how sure the system is. Nothing here is
 * "confirmed" unless the user did it; confirming records intent, it does not check the science.
 */
export function ProfilePanel({ onAsk, onAutomaticSearch, onGoTo, compact = false }: {
  onAsk?: (text: string) => void; onAutomaticSearch?: () => void
  /** Opens another tab without running anything; used for "Go to Papers" once papers exist. */
  onGoTo?: (tab: ResultsTab) => void
  compact?: boolean
}) {
  const { bundle, refresh, thinking, confirmProfileAndSearch } = useProject()
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [resolving, setResolving] = useState<string | null>(null)
  const [resolution, setResolution] = useState('')
  if (!bundle) return null
  const { profile, profileMeta: meta, clarification } = bundle
  const projectId = bundle.project.id

  const run = async (key: string, action: () => Promise<void>, reload = true) => {
    setBusy(key)
    setError(null)
    try {
      await action()
      if (reload) await refresh()
      return true
    } catch (e) {
      setError(describeError(e))
      if (key === 'confirm' && e instanceof ApiError && e.status === 409) await refresh()
      return false
    } finally {
      setBusy(null)
    }
  }

  const startEdit = (f: ProfileField) => { setEditing(f.key); setDraft(f.value); setError(null) }
  const save = async (f: ProfileField) => {
    const text = draft.trim()
    if (!text) { setError('Write something, or cancel to keep the current value.'); return }
    const value = LIST_FIELDS.has(f.key) ? text.split(';').map((v) => v.trim()).filter(Boolean) : text
    if (await run(f.key, () => setProfileField(projectId, f.key, value))) setEditing(null)
  }

  const confirmed = meta?.status === 'CLARIFIED'
  const searchOnConfirm = onAutomaticSearch && (bundle.journey?.current ?? bundle.project.currentStage) === 'clarify'
  const kw = clarification?.keywords
  const hasTerms = !!kw && (kw.core.length > 0 || kw.synonyms.length > 0 || kw.optional.length > 0)
  const filled = profile.filter((f) => f.value).length
  const keywordState = clarification?.keywordState
  // Papers already exist once the search has run: the next action only opens them, it never starts a new run.
  const literature = bundle.journey?.steps.find((s) => s.id === 'literature')?.status
  const papersStarted = bundle.papers.length > 0 || (!!literature && literature !== 'not_started')
  const waiting = busy !== null || thinking || !!clarification?.pendingTurn
  const confirmHint = !meta?.canConfirm
    ? (meta?.blocking.length ? null : 'Keep answering in the chat until the key details are filled in.')
    : thinking || clarification?.pendingTurn ? 'Wait for the current reply to finish.' : null

  const visibleFields = compact
    ? profile.filter((f) => CORE_FIELDS.has(f.key) || !!f.value || editing === f.key)
    : profile
  const hiddenOptional = compact
    ? profile.filter((f) => !CORE_FIELDS.has(f.key) && !f.value && editing !== f.key)
    : []

  const renderFieldItem = (f: ProfileField, i: number) => {
    const st = FIELD_STATUS[f.status]
    const isEditing = editing === f.key
    return (
      <li key={f.key} className={clsx(CARD, 'flex gap-3')}>
        {!compact && <span aria-hidden className="tabular mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-sunken font-mono text-[0.7rem] font-semibold text-ink-soft">{i + 1}</span>}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="font-sans text-sm font-semibold tracking-normal">{f.label}</h3>
            <Badge tone={st.tone}>{st.label}</Badge>
            {f.value && <span className="text-xs text-ink-faint">from {PROVENANCE[f.source]}</span>}
            <button type="button" onClick={() => (isEditing ? setEditing(null) : startEdit(f))} aria-label={`${isEditing ? 'Cancel editing' : 'Edit'} ${f.label}`}
              className="ml-auto inline-flex size-8 items-center justify-center rounded-full text-ink-faint transition-colors hover:bg-sunken hover:text-brand">
              <Pencil aria-hidden size={14} />
            </button>
          </div>
          {isEditing ? (
            <div className="mt-2">
              <label htmlFor={`f-${f.key}`} className="sr-only">{f.label}</label>
              <textarea id={`f-${f.key}`} rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus
                className="w-full resize-none rounded-lg border border-line-strong bg-canvas px-3 py-2 text-sm outline-none focus:border-brand" />
              {LIST_FIELDS.has(f.key) && <p className="text-xs text-ink-faint">Separate items with “;”.</p>}
              <div className="mt-2 flex gap-2">
                <button type="button" disabled={busy !== null} onClick={() => save(f)}
                  className="btn-aurora inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-night disabled:opacity-50">
                  {busy === f.key && <Loader2 aria-hidden size={13} className="animate-spin" />}Save
                </button>
                <button type="button" onClick={() => setEditing(null)}
                  className="inline-flex h-8 items-center rounded-full border border-line-strong px-3.5 text-xs font-medium text-ink-soft hover:border-brand hover:text-brand">
                  Cancel
                </button>
              </div>
            </div>
          ) : f.value ? (
            compact ? <details className="mt-1 text-sm text-ink-soft"><summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden"><span className="line-clamp-2">{f.value}</span><span className="sr-only">Show full {f.label}</span></summary><p className="mt-2">{f.value}</p></details> : <p className="mt-1.5 text-sm text-ink-soft">{f.value}</p>
          ) : (
            <p className="mt-1.5 text-sm italic text-ink-faint">{f.hint ? `Not provided yet. ${f.hint}` : 'Not provided yet.'}</p>
          )}
        </div>
      </li>
    )
  }

  const missingFields = new Set(
    (meta?.blocking ?? []).filter((code) => code.startsWith('MISSING:')).map((code) => code.slice('MISSING:'.length)),
  )
  const visibleBlocking = (meta?.blocking ?? []).filter(
    (code) => !code.startsWith('UNCONFIRMED:') || !missingFields.has(code.slice('UNCONFIRMED:'.length)),
  )

  return (
    <div className="space-y-3">
      <section aria-label="Profile status" className={CARD}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-sans text-lg font-semibold tracking-normal">{compact ? 'Research profile' : 'Research brief'}</h2>
          {!compact && meta && <span className="tabular rounded-md bg-sunken px-2 py-0.5 font-mono text-[0.7rem] text-ink-soft">v{meta.version}</span>}
          {meta && <Badge tone={confirmed ? 'ok' : 'info'} icon={confirmed ? CheckCircle2 : undefined}>
            {confirmed ? 'Confirmed' : meta.status === 'NEEDS_REVIEW' ? 'Needs your review' : 'Draft'}
          </Badge>}
          <span className="tabular ml-auto text-xs text-ink-faint">{filled}/{profile.length} details filled in</span>
        </div>
        {compact && <p className="mt-1 text-sm text-ink-soft">Your research idea, sharpened through a few questions.</p>}
        {meta && <>
          {!!meta.openQuestions?.length && (
            <div className="mt-3 text-sm">
              <h3 className="font-semibold">Open questions</h3>
              <ul className="list-disc pl-5 text-ink-soft">
                {meta.openQuestions.map((question) => <li key={question}>{question}</li>)}
              </ul>
            </div>
          )}
          {!confirmed && visibleBlocking.length > 0 && (
            <div className="mt-2.5">
              <p className="text-xs font-semibold">Before you can confirm</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-sm text-ink-soft">
                {visibleBlocking.map((code) => {
                  const issue = meta.issues?.find(({ id }) => code === `CONFLICT:${id}` || code === `SCOPE:${id}`)
                  if (!issue) return <li key={code}>{describeBlocking(code)}</li>
                  return <li key={code}>
                    {issue.description}
                    {resolving === issue.id ? (
                      <form className="my-2 space-y-2" onSubmit={async (event) => {
                        event.preventDefault()
                        if (resolution.trim() && await run(issue.id, () => resolveProfileIssue(projectId, issue.id, issue.fingerprint, resolution.trim()))) setResolving(null)
                      }}>
                        <label className="block">
                          How did you resolve this?
                          <textarea required value={resolution} onChange={(event) => setResolution(event.target.value)}
                            className="mt-1 block w-full rounded-lg border border-line bg-canvas px-2 py-1" />
                        </label>
                        <button disabled={busy !== null || !resolution.trim()} className="mr-3 text-brand disabled:opacity-50">Save resolution</button>
                        <button type="button" onClick={() => setResolving(null)}>Cancel</button>
                      </form>
                    ) : issue.fingerprint && (
                      <button type="button" className="ml-2 text-brand" onClick={() => { setResolution(''); setResolving(issue.id) }}>Resolve</button>
                    )}
                  </li>
                })}
              </ul>
            </div>
          )}
          {!confirmed && (
            <div className="mt-3">
              <button type="button" disabled={!meta.canConfirm || waiting}
                onClick={() => searchOnConfirm
                  ? run('confirm', () => confirmProfileAndSearch(meta.version, onAutomaticSearch), false)
                  : run('confirm', () => confirmProfile(projectId, meta.version))}
                className="btn-aurora inline-flex h-10 items-center gap-1.5 rounded-full px-5 text-sm font-semibold text-night disabled:opacity-40">
                {busy === 'confirm' && <Loader2 aria-hidden size={14} className="animate-spin" />}
                {searchOnConfirm ? 'Confirm & find papers' : 'Confirm profile'}
              </button>
              {confirmHint && <p className="mt-1.5 text-xs text-ink-soft">{confirmHint}</p>}
              <p className="mt-1.5 text-xs text-ink-faint">Confirming records what you intend to study. It does not check the science.</p>
            </div>
          )}
          {confirmed && papersStarted && (onGoTo
            ? <button type="button" onClick={() => onGoTo('papers')}
              className="btn-aurora mt-3 inline-flex h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold">
              Go to Papers <ArrowRight aria-hidden size={15} />
            </button>
            : <p className="mt-3 text-sm text-ink-soft">Papers for this profile are in the Papers tab.</p>)}
          {confirmed && !papersStarted && onAsk && (
            <button type="button" onClick={() => onAsk('Find papers')} disabled={thinking}
              className="btn-aurora mt-3 inline-flex h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold disabled:opacity-40">
              Find papers with this profile <ArrowRight aria-hidden size={15} />
            </button>
          )}
        </>}
      </section>

      {error && <p role="alert" className="rounded-lg bg-bad-bg px-3 py-2 text-sm text-bad">{error}</p>}

      {!compact && <ul aria-label="Profile field status" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(['confirmed', 'inferred', 'tentative', 'missing'] as const).map((k) => {
          const n = profile.filter((f) => f.status === k).length
          const tone = { confirmed: 'border-ok/25 bg-ok-bg text-ok', inferred: 'border-info/20 bg-info-bg text-info', tentative: 'border-warn/25 bg-warn-bg text-warn', missing: 'border-bad/20 bg-bad-bg text-bad' }[k]
          return <li key={k} className={clsx('flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-medium', tone)}><span className="truncate">{`${FIELD_STATUS[k].label}: ${n}`}</span></li>
        })}
      </ul>}

      <ol className="space-y-2" aria-label="Profile details">
        {visibleFields.map(renderFieldItem)}
      </ol>

      {hiddenOptional.length > 0 && (
        <details>
          <summary className="cursor-pointer py-2 text-xs font-medium text-ink-soft">Optional details ({hiddenOptional.length})</summary>
          <ol className="space-y-2" aria-label="Optional profile details">
            {hiddenOptional.map(renderFieldItem)}
          </ol>
        </details>
      )}

      {(hasTerms || clarification?.searchQuery) && (
        <details open={!compact || !!meta?.canConfirm}>
        <summary className="cursor-pointer py-2 text-xs font-medium text-ink-soft">Search keywords &amp; query</summary>
        <section aria-label="Search terms" className={CARD}>
          <h3 className="font-sans text-sm font-semibold tracking-normal">Search keywords</h3>
          <p className="mt-0.5 text-xs text-ink-faint">{confirmed ? 'Keywords used for the paper search.' : 'Keywords the paper search will use once the profile is confirmed.'}</p>
          {([['Core', kw?.core ?? [], 'bg-brand-soft text-brand'], ['Synonyms', kw?.synonyms ?? [], 'bg-sunken text-ink-soft'], ['Optional', kw?.optional ?? [], 'bg-sunken text-ink-faint']] as const)
            .filter(([, list]) => list.length > 0)
            .map(([label, list, cls]) => (
              <div key={label} className="mt-2.5">
                <p className={SECTION}>{label}</p>
                <ul className="mt-1 flex flex-wrap gap-1.5">
                  {list.map((t) => <li key={t} className={clsx('rounded-full px-2.5 py-0.5 text-xs', cls)}>{t}</li>)}
                </ul>
              </div>
            ))}
          {clarification?.searchQuery && (
            <div className="mt-3">
              <p className={SECTION}>Search query</p>
              <code className="mt-1 block overflow-x-auto rounded-lg bg-canvas px-3 py-2 font-mono text-xs text-ink-soft">{clarification.searchQuery}</code>
            </div>
          )}
        </section>
        </details>
      )}
      {meta?.canConfirm && (keywordState === 'STALE' || keywordState === 'MISSING') && (
        <div className={CARD}>
          <p className="text-sm text-ink-soft">{keywordState === 'STALE' ? 'The search keywords are out of date with your latest answers.' : 'No search keywords yet.'} The search can still run on the profile as it is.</p>
          {onAsk && !clarification?.pendingTurn && (
            <button type="button" disabled={thinking} className="mt-2 text-sm font-medium text-brand disabled:opacity-50" onClick={() => onAsk(regenerateKeywordsRequest)}>
              {keywordState === 'STALE' ? 'Refresh keywords' : 'Generate keywords'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
