import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, type Location } from 'react-router-dom'
import { Eye, EyeOff, LoaderCircle } from 'lucide-react'
import { EMAIL_RE, MIN_PASSWORD, useAuth } from '@/store/auth'
import { Button } from '@/components/ui'
import { AuthShell, Field, inputCls } from './AuthShell'
import { PasswordInput } from './PasswordInput'
import { useDocumentTitle } from '@/lib/useDocumentTitle'

type Errors = { name?: string; email?: string; password?: string; confirm?: string }

function validate(name: string, email: string, password: string, confirm: string): Errors {
  const e: Errors = {}
  if (!name.trim()) e.name = 'Enter your name.'
  if (!email.trim()) e.email = 'Enter your email address.'
  else if (!EMAIL_RE.test(email.trim())) e.email = 'Enter an email like name@university.edu.'
  if (!password) e.password = 'Choose a password.'
  else if (password.length < MIN_PASSWORD) e.password = `Use at least ${MIN_PASSWORD} characters.`
  if (password && !confirm) e.confirm = 'Enter the password again.'
  else if (confirm !== password) e.confirm = 'Passwords do not match.'
  return e
}

export function RegisterPage() {
  useDocumentTitle('Create account — Scholia')
  const { user, isSample, register } = useAuth()
  const location = useLocation()
  const from = (location.state as { from?: Location } | null)?.from
  const dest = from ? `${from.pathname}${from.search}${from.hash}` : '/projects'

  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' })
  const [show, setShow] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const summary = useRef<HTMLDivElement>(null)

  useEffect(() => { if (attempt > 0) summary.current?.focus() }, [attempt])

  if (user && !isSample) return <Navigate to={dest} replace />

  const change = (field: keyof Errors, value: string) => {
    const next = { ...form, [field]: value }
    setForm(next)
    if (errors[field]) {
      const v = validate(next.name, next.email, next.password, next.confirm)
      setErrors((e) => ({ ...e, [field]: v[field] }))
    }
  }

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    const next = validate(form.name, form.email, form.password, form.confirm)
    setErrors(next)
    setServerError(null)
    if (Object.keys(next).length > 0) { setAttempt((a) => a + 1); return }
    setBusy(true)
    const err = await register(form.name, form.email, form.password)
    if (err) { setServerError(err); setAttempt((a) => a + 1); setBusy(false) }
  }

  const list: [string, string][] = [
    ...(serverError ? [['', serverError] as [string, string]] : []),
    ...(Object.entries(errors).filter(([, m]) => m) as [string, string][]),
  ]

  const input = (id: keyof Errors, props: React.InputHTMLAttributes<HTMLInputElement>) => {
    const control = {
      ...props,
      id,
      value: form[id],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(id, event.target.value),
      'aria-invalid': !!errors[id],
      'aria-describedby': errors[id] ? `${id}-error` : undefined,
      className: inputCls(!!errors[id]),
    }
    return id === 'password' || id === 'confirm'
      ? <PasswordInput {...control} withReveal={id === 'password'} />
      : <input {...control} />
  }

  return (
    <AuthShell headline={<>Start your next literature review <em className="text-aurora">here.</em></>}>
      <h1>Create account</h1>
      <p className="mt-1.5 text-sm text-ink-soft">One account for all your research projects.</p>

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
        <Field id="name" label="Name" error={errors.name}>
          {input('name', { type: 'text', autoComplete: 'name', autoFocus: true, placeholder: 'Your name' })}
        </Field>
        <Field id="email" label="Email" error={errors.email}>
          {input('email', { type: 'email', inputMode: 'email', autoComplete: 'email', placeholder: 'name@university.edu' })}
        </Field>
        <Field id="password" label="Password" error={errors.password}>
          <div className="relative">
            {input('password', { type: show ? 'text' : 'password', autoComplete: 'new-password' })}
            <button type="button" onClick={() => setShow((s) => !s)} aria-pressed={show}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute right-0.5 top-0.5 flex size-10 items-center justify-center rounded-md text-ink-soft hover:bg-sunken hover:text-ink">
              {show ? <EyeOff aria-hidden size={18} /> : <Eye aria-hidden size={18} />}
            </button>
          </div>
        </Field>
        <Field id="confirm" label="Confirm password" error={errors.confirm}>
          {input('confirm', { type: show ? 'text' : 'password', autoComplete: 'new-password' })}
        </Field>

        <Button type="submit" variant="primary" className="h-11 w-full" disabled={busy}
          icon={busy ? LoaderCircle : undefined}>
          {busy ? 'Creating account…' : 'Create account'}
        </Button>
      </form>

      <p className="mt-4 text-center text-sm text-ink-soft">
        Already have an account? <Link to="/login" state={location.state}>Sign in</Link>
      </p>
    </AuthShell>
  )
}
