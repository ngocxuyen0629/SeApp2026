import { useState } from 'react'
import { CheckCircle2, Loader2, Pencil } from 'lucide-react'
import { confirmProfile, describeError, reviewProfile, setProfileField } from '@/api/client'
import { describeBlocking } from '@/api/mappers'
import { Badge } from '@/components/ui'
import { FIELD_STATUS, PROVENANCE } from '@/lib/labels'
import { useProject } from '@/store/project'
import type { ProfileField } from '@/types'

const CARD = 'rounded-2xl border border-line bg-surface p-4'
const LIST_FIELDS = new Set(['constraints'])

/**
 * The problem profile: what is known about the idea, who said it, and how sure the system is. Nothing here is
 * "confirmed" unless the user did it; confirming records intent, it does not check the science.
 */
export function ProfilePanel() {
  const { bundle, refresh } = useProject()
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!bundle) return null
  const { profile, profileMeta: meta } = bundle
  const projectId = bundle.project.id

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key)
    setError(null)
    try {
      await action()
      await refresh()
      return true
    } catch (e) {
      setError(describeError(e))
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

  const reviewed = !!meta && meta.lastReviewedVersion === meta.version
  const confirmed = meta?.status === 'CLARIFIED'

  return (
    <div className="space-y-3">
      {meta && (
        <section aria-label="Profile status" className={CARD}>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={confirmed ? 'ok' : 'info'} icon={confirmed ? CheckCircle2 : undefined}>
              {confirmed ? 'Confirmed by you' : meta.status === 'NEEDS_REVIEW' ? 'Needs your review' : 'Draft'}
            </Badge>
            <span className="tabular text-xs text-ink-faint">Version {meta.version}</span>
          </div>
          {!confirmed && meta.blocking.length > 0 && (
            <div className="mt-2.5">
              <p className="text-xs font-semibold">Before you can confirm</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-sm text-ink-soft">
                {meta.blocking.map((b) => <li key={b}>{describeBlocking(b)}</li>)}
              </ul>
            </div>
          )}
          {!confirmed && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {!reviewed ? (
                <button type="button" disabled={!meta.canReview || busy !== null} onClick={() => run('review', () => reviewProfile(projectId, meta.version))}
                  className="btn-aurora inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-night disabled:opacity-40">
                  {busy === 'review' && <Loader2 aria-hidden size={14} className="animate-spin" />}I have read this profile
                </button>
              ) : (
                <button type="button" disabled={!meta.canConfirm || busy !== null} onClick={() => run('confirm', () => confirmProfile(projectId, meta.version))}
                  className="btn-aurora inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-night disabled:opacity-40">
                  {busy === 'confirm' && <Loader2 aria-hidden size={14} className="animate-spin" />}Confirm profile
                </button>
              )}
              <p className="text-xs text-ink-faint">Confirming records what you intend to study. It does not check the science.</p>
            </div>
          )}
        </section>
      )}

      {error && <p role="alert" className="rounded-lg bg-bad-bg px-3 py-2 text-sm text-bad">{error}</p>}

      <ul className="space-y-2">
        {profile.map((f) => {
          const st = FIELD_STATUS[f.status]
          const isEditing = editing === f.key
          return (
            <li key={f.key} className={CARD}>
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
                <p className="mt-1.5 text-sm text-ink-soft">{f.value}</p>
              ) : (
                <p className="mt-1.5 text-sm text-ink-faint">Not provided yet. {f.hint}</p>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
