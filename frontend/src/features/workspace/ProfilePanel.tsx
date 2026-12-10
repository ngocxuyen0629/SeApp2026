import { useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { ArrowRight, Check, CheckCircle2, Loader2, Pencil } from 'lucide-react'
import { confirmProfile, describeError, regenerateKeywordsRequest, resolveProfileIssue, setProfileField, type ResultsTab } from '@/api/client'
import { ApiError } from '@/api/http'
import { describeBlocking } from '@/api/mappers'
import { FIELD_STATUS, PROVENANCE } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { ProfileField } from '@/types'
import { SECTION } from './shared'
import { BrandPattern } from './BrandPattern'

const CARD = 'rounded-xl border border-line bg-surface'
const LIST_FIELDS = new Set(['constraints'])
const CORE_FIELDS = new Set(['topic', 'domain', 'research_problem', 'target', 'context'])
// These are the field groups used in the API's confirmation blockers.
const FIELD_REQUIREMENTS = ['topic', 'domain', 'research_problem', 'target|context']

/**
 * The problem profile: what is known about the idea, who said it, and how sure the system is. Nothing here is
 * "confirmed" unless the user did it; confirming records intent, it does not check the science.
 */
export function ProfilePanel({ onAsk, onAutomaticSearch, onGoTo, confirmationToolbar, compact = false }: {
  onAsk?: (text: string) => void; onAutomaticSearch?: () => void
  /** Opens another tab without running anything; used for "Go to Papers" once papers exist. */
  onGoTo?: (tab: ResultsTab) => void
  confirmationToolbar?: HTMLElement | null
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
  const currentStage = bundle.journey?.current ?? bundle.project.currentStage
  const continueToPapers = currentStage === 'literature' && onGoTo
  const kw = clarification?.keywords
  const hasTerms = !!kw && (kw.core.length > 0 || kw.synonyms.length > 0 || kw.optional.length > 0)
  const keywordState = clarification?.keywordState
  const literature = bundle.journey?.steps.find((s) => s.id === 'literature')?.status
  const papersStarted = bundle.papers.length > 0 || !!bundle.automaticSearchRequested || literature === 'completed'
  const searchOnConfirm = onAutomaticSearch && (
    currentStage === 'clarify' || currentStage === 'idea' || currentStage === 'literature'
  )
  const waiting = busy !== null || thinking || !!clarification?.pendingTurn
  const confirmHint = !meta?.canConfirm
    ? (meta?.blocking.length ? null : 'Add more details to confirm.')
    : thinking || clarification?.pendingTurn ? 'Waiting for the current reply…' : null

  const confirm = async () => {
    if (!meta?.canConfirm || confirmed || waiting) return
    if (searchOnConfirm) {
      await run('confirm', () => confirmProfileAndSearch(meta.version, onAutomaticSearch), false)
    } else if (await run('confirm', () => confirmProfile(projectId, meta.version)) && continueToPapers) {
      continueToPapers('papers')
    }
  }

  const visibleFields = compact
    ? profile.filter((f) => CORE_FIELDS.has(f.key) || !!f.value || editing === f.key)
    : profile
  const renderFieldItem = (f: ProfileField, i: number) => {
    const isEditing = editing === f.key
    const showSource = f.value && f.source !== 'user' && !(f.status === 'inferred' && f.source === 'ai')
    return (
      <li key={f.key} className="flex gap-3 px-4 py-3">
        {!compact && <span aria-hidden className="tabular mt-1 text-xs text-ink-soft">{i + 1}</span>}
        <div className="min-w-0 flex-1">
          <div className="flex min-h-8 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3 className="font-sans text-sm font-semibold tracking-normal">{f.label}</h3>
              {showSource && <span className="text-xs text-ink-faint">from {PROVENANCE[f.source]}</span>}
            </div>
            {f.value && f.status !== 'missing' && (
              <span className="ml-auto text-xs text-ink-soft">{FIELD_STATUS[f.status].label}</span>
            )}
          </div>
          {isEditing ? (
            <div className="workspace-reveal mt-2">
              <label htmlFor={`f-${f.key}`} className="sr-only">{f.label}</label>
              <textarea id={`f-${f.key}`} rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus
                aria-describedby={f.hint || LIST_FIELDS.has(f.key) ? `hint-${f.key}` : undefined}
                className="w-full resize-none rounded-lg border border-line-strong bg-canvas px-3 py-2 text-sm outline-none focus:border-brand" />
              {(f.hint || LIST_FIELDS.has(f.key)) && <p id={`hint-${f.key}`} className="text-xs text-ink-faint">
                {[f.hint, LIST_FIELDS.has(f.key) && 'Separate items with “;”.'].filter(Boolean).join(' ')}
              </p>}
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
          ) : f.value && <p className="max-w-[65ch] whitespace-pre-wrap text-sm leading-relaxed text-ink-soft [overflow-wrap:anywhere]">{f.value}</p>}
        </div>
        <button type="button" onClick={() => (isEditing ? setEditing(null) : startEdit(f))} aria-label={`${isEditing ? 'Cancel editing' : 'Edit'} ${f.label}`}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-brand-soft hover:text-brand focus-visible:outline-2 focus-visible:outline-brand">
          <Pencil aria-hidden size={14} />
        </button>
      </li>
    )
  }

  const blocking = new Set(meta?.blocking)
  const visibleBlocking = [...blocking].filter(
    (code) => !code.startsWith('UNCONFIRMED:') || !blocking.has(`MISSING:${code.slice('UNCONFIRMED:'.length)}`),
  )
  const unmetRequirements = FIELD_REQUIREMENTS.filter(
    (group) => blocking.has(`MISSING:${group}`) || blocking.has(`UNCONFIRMED:${group}`),
  ).length
  const requirementCount = `${FIELD_REQUIREMENTS.length - unmetRequirements}/${FIELD_REQUIREMENTS.length} requirements met`

  return (
    <div className="min-w-0">
      {confirmationToolbar && !confirmed && meta?.canConfirm && (!waiting || busy === 'confirm') && createPortal(
        <button type="button" onClick={confirm} disabled={waiting}
          className="btn-aurora inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-semibold text-white disabled:opacity-50">
          {busy === 'confirm' ? <Loader2 aria-hidden size={13} className="animate-spin" /> : <Check aria-hidden size={13} strokeWidth={3} />}
          Mark as done
        </button>,
        confirmationToolbar,
      )}
      <div className={CARD}>
        <section aria-label="Profile status" className="relative overflow-hidden rounded-t-xl bg-brand px-4 py-3 text-white">
          <BrandPattern fade />
          <div className="relative space-y-1">
          <h2 className="font-sans text-lg font-semibold tracking-normal text-white">{compact ? 'Research profile' : 'Research brief'}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden">
            {!compact && meta && <span className="tabular rounded-md bg-sunken px-2 py-0.5 font-mono text-[0.7rem] text-ink-soft">v{meta.version}</span>}
            {(confirmed || meta?.status === 'NEEDS_REVIEW') && <span className="inline-flex items-center gap-1 text-xs font-medium text-white">
              {confirmed && <CheckCircle2 aria-hidden size={14} />}
              {confirmed ? 'Confirmed' : 'Review needed'}
            </span>}
            {(confirmed || meta?.canConfirm) && visibleBlocking.length === 0 && (
              <span className="tabular text-xs text-white">{requirementCount}</span>
            )}
          </div>
          {meta && <>
            {!confirmed && visibleBlocking.length > 0 && (
              <details className="mt-1">
                <summary className="tabular w-fit cursor-pointer rounded py-1.5 text-xs font-medium text-white hover:underline focus-visible:outline-2 focus-visible:outline-white">
                  {requirementCount}{visibleBlocking.length > unmetRequirements && ' · Review needed'}
                </summary>
                <ul className="list-disc space-y-0.5 pl-5 text-sm text-white">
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
                              className="mt-1 block w-full rounded-lg border border-line bg-canvas px-2 py-1 text-ink" />
                          </label>
                          <button disabled={busy !== null || !resolution.trim()} className="mr-3 text-white underline disabled:opacity-50">Save resolution</button>
                          <button type="button" onClick={() => setResolving(null)}>Cancel</button>
                        </form>
                      ) : issue.fingerprint && (
                        <button type="button" className="ml-2 text-white underline" onClick={() => { setResolution(''); setResolving(issue.id) }}>Resolve</button>
                      )}
                    </li>
                  })}
                </ul>
              </details>
            )}
            {!confirmed && (
              <div className="mt-3">
                <button type="button" disabled={!meta.canConfirm || waiting} onClick={confirm}
                  className="inline-flex h-10 items-center gap-1.5 rounded-full bg-surface px-5 text-sm font-semibold text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:bg-white/70 disabled:text-ink-soft">
                  {busy === 'confirm' && <Loader2 aria-hidden size={14} className="animate-spin" />}
                  {searchOnConfirm ? 'Confirm & find papers' : 'Confirm profile'}
                </button>
                {confirmHint && <p className="mt-1.5 text-xs text-white">{confirmHint}</p>}
              </div>
            )}
            {confirmed && papersStarted && onGoTo &&
              <button type="button" onClick={() => onGoTo('papers')}
                className="mt-2 inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-surface px-3 text-sm font-semibold text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                Go to Papers <ArrowRight aria-hidden size={15} />
              </button>}
            {confirmed && !papersStarted && onAsk && (
              <button type="button" onClick={() => onAsk('Find papers')} disabled={thinking}
                className="mt-3 inline-flex h-10 items-center gap-2 rounded-full bg-surface px-5 text-sm font-semibold text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:bg-white/70 disabled:text-ink-soft">
                Find papers <ArrowRight aria-hidden size={15} />
              </button>
            )}
          </>}
          </div>
        </section>

        {error && <p role="alert" className="border-t border-line bg-bad-bg px-4 py-2 text-sm text-bad">{error}</p>}

        <ol className="divide-y divide-line border-t border-line" aria-label="Profile details">
          {visibleFields.map(renderFieldItem)}
        </ol>

        {(hasTerms || clarification?.searchQuery) && (
          <details open={!compact || !!meta?.canConfirm} className="border-t border-line px-4">
            <summary className="cursor-pointer py-3 text-sm font-semibold text-ink">Search terms</summary>
            <section aria-label="Search terms" className="space-y-3 pb-4">
              {([['Core', kw?.core ?? [], 'bg-brand-soft text-brand'], ['Synonyms', kw?.synonyms ?? [], 'bg-sunken text-ink-soft'], ['Optional', kw?.optional ?? [], 'bg-sunken text-ink-faint']] as const)
                .filter(([, list]) => list.length > 0)
                .map(([label, list, cls]) => (
                  <div key={label}>
                    <p className={SECTION}>{label}</p>
                    <ul className="mt-1 flex flex-wrap gap-1.5">
                      {list.map((t) => <li key={t} className={clsx('rounded-full px-2.5 py-0.5 text-xs', cls)}>{t}</li>)}
                    </ul>
                  </div>
                ))}
              {clarification?.searchQuery && (
                <div>
                  <p className={SECTION}>Query</p>
                  <code className="mt-1 block overflow-x-auto rounded-lg bg-canvas px-3 py-2 font-mono text-xs text-ink-soft">{clarification.searchQuery}</code>
                </div>
              )}
            </section>
          </details>
        )}
        {meta?.canConfirm && (keywordState === 'STALE' || keywordState === 'MISSING') && (
          <div className="border-t border-line px-4 py-3">
            <p className="text-sm text-ink-soft">{keywordState === 'STALE' ? 'Keywords are out of date.' : 'No keywords yet.'} Search can still run.</p>
            {onAsk && !clarification?.pendingTurn && (
              <button type="button" disabled={thinking} className="mt-2 text-sm font-medium text-brand disabled:opacity-50" onClick={() => onAsk(regenerateKeywordsRequest)}>
                {keywordState === 'STALE' ? 'Refresh keywords' : 'Generate keywords'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
