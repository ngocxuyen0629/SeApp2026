import { Logo } from '../../components/Logo'
import { type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowLeft, CircleAlert, Quote, SearchCheck, ShieldCheck } from 'lucide-react'
import { HERO_BG } from '@/components/hero/constants'
import { Aurora } from '@/components/motion/Aurora'

const POINTS = [
  { icon: Quote, text: 'Every extracted value keeps the quote it came from' },
  { icon: SearchCheck, text: 'Gaps are checked against counter-evidence' },
  { icon: ShieldCheck, text: 'Unknowns stay marked unknown' },
]

/** Split-screen frame shared by the sign-in and sign-up pages. */
export function AuthShell({ headline, children }: { headline: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <aside className="on-dark relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex" style={{ background: HERO_BG }}>
        <Aurora />
        <Link to="/" className="relative flex items-center gap-2 font-semibold text-white no-underline">
          <Logo />
          <span className="font-serif text-lg">SEApp</span>
        </Link>
        <div className="relative max-w-md">
          <h2 className="text-5xl leading-[1.02] text-balance text-white">{headline}</h2>
          <ul className="mt-8 space-y-2.5">
            {POINTS.map(({ icon: Icon, text }) => (
              <li key={text} className="glass flex items-center gap-3 rounded-2xl px-4 py-3 text-sm text-white/80">
                <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-peach"><Icon size={16} /></span>
                {text}
              </li>
            ))}
          </ul>
          <ol className="mt-8 flex items-center gap-1.5" aria-label="The six steps">
            {['Clarify', 'Papers', 'Compare', 'Gaps', 'Validate', 'Directions'].map((step, i) => (
              <li key={step} className="flex items-center gap-1.5">
                {i > 0 && <span aria-hidden className="h-px w-3 bg-white/20" />}
                <span className="rounded-full bg-white/8 px-2.5 py-1 font-mono text-[0.62rem] uppercase tracking-[0.06em] text-white/60">{step}</span>
              </li>
            ))}
          </ol>
        </div>
        <p className="relative text-xs text-white/50">Research Discovery Platform</p>
      </aside>

      <main id="main" className="flex flex-col px-4 py-6 sm:px-8">
        <Link to="/" className="inline-flex h-10 w-fit items-center gap-1 text-sm font-medium text-ink-soft no-underline hover:text-ink">
          <ArrowLeft aria-hidden size={16} /> Back to home
        </Link>
        <div className="hero-stagger mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-8">
          <div className="rounded-3xl border border-line bg-surface p-6 shadow-pop sm:p-8">{children}</div>
          <p className="mt-5 text-center text-sm text-ink-soft">
            Just looking around? <Link to="/demo">Explore with sample data</Link>
          </p>
        </div>
      </main>
    </div>
  )
}

export const inputCls = (invalid: boolean) => clsx(
  'h-11 w-full rounded-md border bg-surface px-3 text-sm text-ink placeholder:text-ink-faint',
  invalid ? 'border-bad' : 'border-line-strong')

export function PasswordAccentHint({ field, value }: { field: 'password' | 'confirm'; value: string }) {
  const hasAccents = /[đĐ]|\p{Script=Latin}\p{Mark}/u.test(value.normalize('NFD'))
  return (
    <p id={`${field}-accent-hint`} role="status" className="text-sm text-ink-soft">
      {hasAccents && <span className="mt-1 block">Password contains accented characters. Switch to EN if you meant to type without accents.</span>}
    </p>
  )
}

export function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
      {children}
      {error && <p id={`${id}-error`} className="mt-1 flex items-center gap-1 text-sm text-bad"><CircleAlert aria-hidden size={14} />{error}</p>}
    </div>
  )
}
