import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation, type Location } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowLeft, CircleAlert, Eye, EyeOff, FlaskConical, LoaderCircle, Quote, SearchCheck, ShieldCheck } from 'lucide-react'
import { EMAIL_RE, MIN_PASSWORD, useAuth } from '@/store/auth'
import { Button } from '@/components/ui'
import { HERO_BG } from '@/components/hero/constants'
import { Aurora } from '@/components/motion/Aurora'

type Errors = { email?: string; password?: string }

function validate(email: string, password: string): Errors {
  const e: Errors = {}
  if (!email.trim()) e.email = 'Enter your email address.'
  else if (!EMAIL_RE.test(email.trim())) e.email = 'Enter an email like name@university.edu.'
  if (!password) e.password = 'Enter your password.'
  else if (password.length < MIN_PASSWORD) e.password = `Use at least ${MIN_PASSWORD} characters.`
  return e
}

const POINTS = [
  { icon: Quote, text: 'Every extracted value keeps the quote it came from' },
  { icon: SearchCheck, text: 'Gaps are checked against counter-evidence' },
  { icon: ShieldCheck, text: 'Unknowns stay marked unknown' },
]

export function LoginPage() {
  const { user, signIn } = useAuth()
  const location = useLocation()
  const from = (location.state as { from?: Location } | null)?.from
  const dest = from ? `${from.pathname}${from.search}${from.hash}` : '/projects'

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState<'form' | 'demo' | null>(null)
  const summary = useRef<HTMLDivElement>(null)

  // After a failed submit, move focus to the error summary so keyboard and screen-reader users land on it.
  useEffect(() => { if (attempt > 0) summary.current?.focus() }, [attempt])

  if (user) return <Navigate to={dest} replace />

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    const next = validate(email, password)
    setErrors(next)
    if (next.email || next.password) { setAttempt((a) => a + 1); return }
    setBusy('form')
    await signIn(email, password)
  }

  const demo = async () => { setBusy('demo'); await signIn('demo@seapp.dev', 'demo-demo') }

  // Once a field has been flagged, re-check it as the user types so the message clears the moment it is fixed.
  const change = (field: keyof Errors, value: string) => {
    if (field === 'email') setEmail(value); else setPassword(value)
    if (errors[field]) {
      const next = validate(field === 'email' ? value : email, field === 'password' ? value : password)
      setErrors((e) => ({ ...e, [field]: next[field] }))
    }
  }

  const list = Object.entries(errors).filter(([, m]) => m) as [keyof Errors, string][]

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <aside className="on-dark relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex" style={{ background: HERO_BG }}>
        <Aurora />
        <Link to="/" className="relative flex items-center gap-2 font-semibold text-white no-underline">
          <span className="flex size-8 items-center justify-center rounded-md bg-brand"><FlaskConical aria-hidden size={17} /></span>
          <span className="font-serif text-lg">SEApp</span>
        </Link>
        <div className="relative max-w-md">
          <h2 className="text-5xl leading-[1.02] text-balance text-white">Pick up where your last paper left <em className="text-aurora">off.</em></h2>
          <ul className="mt-8 space-y-3">
            {POINTS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-start gap-2.5 text-sm text-white/75">
                <Icon aria-hidden size={16} className="mt-0.5 shrink-0 text-peach" />{text}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-white/50">Research Discovery Platform</p>
      </aside>

      <main id="main" className="flex flex-col px-4 py-6 sm:px-8">
        <Link to="/" className="inline-flex h-10 w-fit items-center gap-1 text-sm font-medium text-ink-soft no-underline hover:text-ink">
          <ArrowLeft aria-hidden size={16} /> Back to home
        </Link>

        <div className="hero-stagger mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-8">
          <h1>Sign in</h1>
          <p className="mt-1.5 text-sm text-ink-soft">Use your email to open your research projects.</p>

          <p className="mt-4 flex gap-2 rounded-md bg-warn-bg px-3 py-2 text-sm text-warn">
            <CircleAlert aria-hidden size={16} className="mt-0.5 shrink-0" />
            <span><span className="font-semibold">Demo mode.</span> Nothing is sent to a server. Any email and a password of {MIN_PASSWORD}+ characters works.</span>
          </p>

          {list.length > 0 && (
            <div ref={summary} role="alert" tabIndex={-1} aria-labelledby="err-title"
              className="mt-4 rounded-md border border-bad/40 bg-bad-bg px-4 py-3 outline-none">
              <h2 id="err-title" className="font-sans text-sm font-semibold text-bad">
                {list.length === 1 ? 'There is 1 problem' : `There are ${list.length} problems`}
              </h2>
              <ul className="mt-1 list-disc pl-5 text-sm">
                {list.map(([field, msg]) => (
                  <li key={field}>
                    <a href={`#${field}`} className="text-bad"
                      onClick={(e) => { e.preventDefault(); document.getElementById(field)?.focus() }}>{msg}</a>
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
                <input id="password" type={show ? 'text' : 'password'} autoComplete="current-password" value={password}
                  onChange={(e) => change('password', e.target.value)}
                  aria-invalid={!!errors.password} aria-describedby={errors.password ? 'password-error' : undefined}
                  className={clsx(inputCls(!!errors.password), 'pr-11')} />
                <button type="button" onClick={() => setShow((s) => !s)} aria-pressed={show}
                  aria-label={show ? 'Hide password' : 'Show password'}
                  className="absolute right-0.5 top-0.5 flex size-10 items-center justify-center rounded-md text-ink-soft hover:bg-sunken hover:text-ink">
                  {show ? <EyeOff aria-hidden size={18} /> : <Eye aria-hidden size={18} />}
                </button>
              </div>
            </Field>

            <Button type="submit" variant="primary" className="h-11 w-full" disabled={busy !== null}
              icon={busy === 'form' ? LoaderCircle : undefined}>
              {busy === 'form' ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>

          <div className="my-5 flex items-center gap-3 text-xs text-ink-faint" aria-hidden>
            <span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" />
          </div>
          <Button className="h-11 w-full" onClick={demo} disabled={busy !== null}
            icon={busy === 'demo' ? LoaderCircle : undefined}>
            {busy === 'demo' ? 'Opening demo…' : 'Continue with the demo account'}
          </Button>
        </div>
      </main>
    </div>
  )
}

const inputCls = (invalid: boolean) => clsx(
  'h-11 w-full rounded-md border bg-surface px-3 text-sm text-ink placeholder:text-ink-faint',
  invalid ? 'border-bad' : 'border-line-strong')

function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
      {children}
      {error && <p id={`${id}-error`} className="mt-1 flex items-center gap-1 text-sm text-bad"><CircleAlert aria-hidden size={14} />{error}</p>}
    </div>
  )
}
