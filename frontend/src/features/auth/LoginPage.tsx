import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, type Location } from 'react-router-dom'
import { CircleAlert, Eye, EyeOff, LoaderCircle } from 'lucide-react'
import { EMAIL_RE, MIN_PASSWORD, useAuth } from '@/store/auth'
import { Button } from '@/components/ui'
import { AuthShell, Field, inputCls } from './AuthShell'
import { PasswordInput } from './PasswordInput'
import { useDocumentTitle } from '@/lib/useDocumentTitle'

type Errors = { email?: string; password?: string }

function validate(email: string, password: string): Errors {
  const e: Errors = {}
  if (!email.trim()) e.email = 'Enter your email address.'
  else if (!EMAIL_RE.test(email.trim())) e.email = 'Enter an email like name@university.edu.'
  if (!password) e.password = 'Enter your password.'
  else if (password.length < MIN_PASSWORD) e.password = 'That password is too short.'
  return e
}

/** Accounts created by the backend's dev seeder (SEED_USERS=true). */
const TEST_ACCOUNTS = [
  { email: 'demo@seapp.dev', password: 'demo123', label: 'Demo researcher' },
  { email: 'alice@seapp.dev', password: 'alice123', label: 'Alice' },
  { email: 'bob@seapp.dev', password: 'bob123', label: 'Bob' },
  { email: 'admin@seapp.dev', password: 'admin123', label: 'Admin' },
]

export function LoginPage() {
  useDocumentTitle('Sign in — Scholia')
  const { user, isSample, signIn } = useAuth()
  const location = useLocation()
  const from = (location.state as { from?: Location } | null)?.from
  const dest = from ? `${from.pathname}${from.search}${from.hash}` : '/projects'

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const summary = useRef<HTMLDivElement>(null)

  // After a failed submit, move focus to the error summary so keyboard and screen-reader users land on it.
  useEffect(() => { if (attempt > 0) summary.current?.focus() }, [attempt])

  if (user && !isSample) return <Navigate to={dest} replace />

  const attemptSignIn = async (em: string, pw: string) => {
    setBusy(true)
    setServerError(null)
    const err = await signIn(em, pw)
    if (err) { setServerError(err); setAttempt((a) => a + 1); setBusy(false) }
  }

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    const next = validate(email, password)
    setErrors(next)
    if (next.email || next.password) { setServerError(null); setAttempt((a) => a + 1); return }
    await attemptSignIn(email, password)
  }

  // Once a field has been flagged, re-check it as the user types so the message clears the moment it is fixed.
  const change = (field: keyof Errors, value: string) => {
    if (field === 'email') setEmail(value); else setPassword(value)
    if (errors[field]) {
      const next = validate(field === 'email' ? value : email, field === 'password' ? value : password)
      setErrors((e) => ({ ...e, [field]: next[field] }))
    }
  }

  const list: [string, string][] = [
    ...(serverError ? [['', serverError] as [string, string]] : []),
    ...(Object.entries(errors).filter(([, m]) => m) as [string, string][]),
  ]

  return (
    <AuthShell headline={<>Pick up where your last paper left <em className="text-aurora">off.</em></>}>
      <h1>Sign in</h1>
      <p className="mt-1.5 text-sm text-ink-soft">Use your email to open your research projects.</p>

      {list.length > 0 && (
        <div ref={summary} role="alert" tabIndex={-1} aria-labelledby="err-title"
          className="mt-4 rounded-md border border-bad/40 bg-bad-bg px-4 py-3 outline-none">
          <h2 id="err-title" className="font-sans text-sm font-semibold text-bad">
            {list.length === 1 ? 'There is 1 problem' : `There are ${list.length} problems`}
          </h2>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {list.map(([field, msg]) => (
              <li key={field || msg}>
                {field ? (
                  <a href={`#${field}`} className="text-bad"
                    onClick={(e) => { e.preventDefault(); document.getElementById(field)?.focus() }}>{msg}</a>
                ) : <span className="text-bad">{msg}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <form onSubmit={submit} noValidate className="mt-5 space-y-4">
        <Field id="email" label="Email" error={errors.email}>
          <input id="email" type="email" inputMode="email" autoComplete="email" value={email} autoFocus
            onChange={(e) => change('email', e.target.value)}
            aria-invalid={!!errors.email} aria-describedby={errors.email ? 'email-error' : undefined}
            className={inputCls(!!errors.email)} placeholder="name@university.edu" />
        </Field>
        <Field id="password" label="Password" error={errors.password}>
          <div className="relative">
            <PasswordInput id="password" type={show ? 'text' : 'password'} autoComplete="current-password" value={password} withReveal
              onChange={(e) => change('password', e.target.value)}
              aria-invalid={!!errors.password} aria-describedby={errors.password ? 'password-error' : undefined}
              className={inputCls(!!errors.password)} />
            <button type="button" onClick={() => setShow((s) => !s)} aria-pressed={show}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute right-0.5 top-0.5 flex size-10 items-center justify-center rounded-md text-ink-soft hover:bg-sunken hover:text-ink">
              {show ? <EyeOff aria-hidden size={18} /> : <Eye aria-hidden size={18} />}
            </button>
          </div>
        </Field>

        <Button type="submit" variant="primary" className="h-11 w-full" disabled={busy}
          icon={busy ? LoaderCircle : undefined}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>

      <p className="mt-4 text-center text-sm text-ink-soft">
        New here? <Link to="/register" state={location.state}>Create an account</Link>
      </p>

      {import.meta.env.DEV && (
        <section aria-labelledby="test-accounts" className="mt-6 rounded-md border border-line bg-sunken px-3 py-3">
          <h2 id="test-accounts" className="flex items-center gap-1.5 font-sans text-xs font-semibold uppercase tracking-wide text-ink-soft">
            <CircleAlert aria-hidden size={13} /> Test accounts (dev only)
          </h2>
          <ul className="mt-2 grid grid-cols-2 gap-2">
            {TEST_ACCOUNTS.map((a) => (
              <li key={a.email}>
                <button type="button" disabled={busy} onClick={() => attemptSignIn(a.email, a.password)}
                  className="w-full rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-left text-sm hover:border-brand disabled:opacity-60">
                  <span className="block font-medium">{a.label}</span>
                  <span className="block truncate text-xs text-ink-faint">{a.email}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </AuthShell>
  )
}
