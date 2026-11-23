import { useState } from 'react'
import clsx from 'clsx'
import { ArrowRight, CheckCircle2, Loader2, Pencil } from 'lucide-react'
import { confirmProfile, describeError, regenerateKeywordsRequest, resolveProfileIssue, setProfileField } from '@/api/client'
import { ApiError } from '@/api/http'
import { describeBlocking } from '@/api/mappers'
import { Badge } from '@/components/ui'
import { FIELD_STATUS, PROVENANCE } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { ProfileField } from '@/types'
import { SECTION } from './shared'

const CARD = 'rounded-xl border border-line bg-surface p-4'
const LIST_FIELDS = new Set(['constraints'])

/**
 * The problem profile: what is known about the idea, who said it, and how sure the system is. Nothing here is
 * "confirmed" unless the user did it; confirming records intent, it does not check the science.
 */
export function ProfilePanel({ onAsk, onAutomaticSearch, compact = false }: {
  onAsk?: (text: string) => void; onAutomaticSearch?: () => void; compact?: boolean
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
  const brief = profile.filter((field) => field.value && field.status === 'confirmed' && !field.deferred && !field.notApplicable)
  const keywordState = clarification?.keywordState

  return (
    <div className="space-y-3">
      {compact && <header className={CARD}>
        <div className="flex items-baseline justify-between gap-2"><h2 className="font-sans text-lg font-semibold">Understand</h2><span className="text-xs text-ink-faint">{profile.filter((f) => f.value).length}/{profile.length} details</span></div>
        <p className="mt-1 text-sm text-ink-soft">Your research intent, scope and constraints, clarified through the conversation.</p>
      </header>}
      {meta && (
        <section aria-label="Profile status" className={CARD}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-sans text-base font-semibold tracking-normal">Research brief</h2>
            {!compact && <span className="tabular rounded-md bg-sunken px-2 py-0.5 font-mono text-[0.7rem] text-ink-soft">v{meta.version}</span>}
            <Badge tone={confirmed ? 'ok' : 'info'} icon={confirmed ? CheckCircle2 : undefined}>
              {confirmed ? 'Confirmed by you' : meta.status === 'NEEDS_REVIEW' ? 'Needs your review' : 'Draft'}
            </Badge>
          </div>
          {brief.length > 0 && (
            <dl className="mt-3 space-y-1.5 text-sm">
              {brief.map((field) => (
                <div key={field.key}>
                  <dt className="inline font-medium">{field.label}{' '}</dt>
                  <dd className="inline text-ink-soft">{field.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {!!meta.openQuestions?.length && (
            <div className="mt-3 text-sm">
              <h3 className="font-semibold">Open questions</h3>
              <ul className="list-disc pl-5 text-ink-soft">
                {meta.openQuestions.map((question) => <li key={question}>{question}</li>)}
              </ul>
            </div>
          )}
          {!confirmed && meta.blocking.length > 0 && (
            <div className="mt-2.5">
              <p className="text-xs font-semibold">Before you can confirm</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-sm text-ink-soft">
                {meta.blocking.map((code) => {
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
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" disabled={!meta.canConfirm || busy !== null || thinking || !!clarification?.pendingTurn}
                onClick={() => searchOnConfirm
                  ? run('confirm', () => confirmProfileAndSearch(meta.version, onAutomaticSearch), false)
                  : run('confirm', () => confirmProfile(projectId, meta.version))}
                className="btn-aurora inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-night disabled:opacity-40">
                {busy === 'confirm' && <Loader2 aria-hidden size={14} className="animate-spin" />}
                {searchOnConfirm ? 'Xác nhận hồ sơ và tìm bài' : 'Confirm profile'}
              </button>
              <p className="text-xs text-ink-faint">Confirming records what you intend to study. It does not check the science.</p>
            </div>
          )}
          {confirmed && onAsk && (
            <button type="button" onClick={() => onAsk('Find papers')} disabled={thinking}
              className="btn-aurora mt-3 inline-flex h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold">
              Find papers with this profile <ArrowRight aria-hidden size={15} />
            </button>
          )}
        </section>
      )}

      {error && <p role="alert" className="rounded-lg bg-bad-bg px-3 py-2 text-sm text-bad">{error}</p>}

      {!compact && <ul aria-label="Profile field status" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(['confirmed', 'inferred', 'tentative', 'missing'] as const).map((k) => {
          const n = profile.filter((f) => f.status === k).length
          const tone = { confirmed: 'border-ok/25 bg-ok-bg text-ok', inferred: 'border-info/20 bg-info-bg text-info', tentative: 'border-warn/25 bg-warn-bg text-warn', missing: 'border-bad/20 bg-bad-bg text-bad' }[k]
          return <li key={k} className={clsx('flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-medium', tone)}><span className="truncate">{`${FIELD_STATUS[k].label}: ${n}`}</span></li>
        })}
      </ul>}

      <ol className="space-y-2" aria-label="Profile details">
        {profile.map((f, i) => {
          const st = FIELD_STATUS[f.status]
          const isEditing = editing === f.key
          return (
            <li key={f.key} className={clsx(CARD, 'flex gap-3')}>
              {!compact && <span aria-hidden className="tabular mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-sunken font-mono text-[0.7rem] font-semibold text-ink-soft">{i + 1}</span>}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                   <h3 className="font-sans text-sm font-semibold tracking-normal">{f.label}</h3>
                    <Badge tone={st.tone}>{st.label}</Badge>
                   {!compact && f.value && <span className="text-xs text-ink-faint">from {PROVENANCE[f.source]}</span>}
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
                  compact ? <details className="mt-1 text-sm text-ink-soft"><summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden"><span className="line-clamp-2">{f.value}</span><span className="sr-only">Show full {f.label}</span></summary><p className="mt-2">{f.value}</p><p className="mt-1 text-xs text-ink-faint">{st.label} · from {PROVENANCE[f.source]}</p></details> : <p className="mt-1.5 text-sm text-ink-soft">{f.value}</p>
                ) : (
                  <p className="mt-1.5 text-sm italic text-ink-faint">{compact ? 'Not provided yet' : `Not provided yet. ${f.hint}`}</p>
                )}
              </div>
            </li>
          )
        })}
      </ol>

      {(hasTerms || clarification?.searchQuery) && (
        <details open={!compact}>
        <summary className="cursor-pointer py-2 text-xs font-medium text-ink-soft">Search terms &amp; query</summary>
        <section aria-label="Search terms" className={CARD}>
          <h3 className="font-sans text-sm font-semibold tracking-normal">Search terms so far</h3>
          <p className="mt-0.5 text-xs text-ink-faint">What I will look for once the profile is confirmed.</p>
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
              <p className={SECTION}>First search</p>
              <code className="mt-1 block overflow-x-auto rounded-lg bg-canvas px-3 py-2 font-mono text-xs text-ink-soft">{clarification.searchQuery}</code>
            </div>
          )}
        </section>
        </details>
      )}
      {meta?.canConfirm && (keywordState === 'STALE' || keywordState === 'MISSING') && (
        <div className={CARD}>
          <p className="text-sm text-ink-soft">Suggested keywords {keywordState === 'STALE' ? 'need refreshing' : 'are unavailable'}. Search can use the current scope.</p>
          {onAsk && !clarification?.pendingTurn && (
            <button type="button" disabled={thinking} className="mt-2 text-sm font-medium text-brand disabled:opacity-50" onClick={() => onAsk(regenerateKeywordsRequest)}>
              Regenerate keywords
            </button>
          )}
        </div>
      )}
    </div>
  )
}
