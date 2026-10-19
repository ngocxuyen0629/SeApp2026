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
          {children}
        </div>
      </main>
    </div>
  )
}

export const inputCls = (invalid: boolean) => clsx(
  'h-11 w-full rounded-md border bg-surface px-3 text-sm text-ink placeholder:text-ink-faint',
  invalid ? 'border-bad' : 'border-line-strong')

export function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
      {children}
      {error && <p id={`${id}-error`} className="mt-1 flex items-center gap-1 text-sm text-bad"><CircleAlert aria-hidden size={14} />{error}</p>}
    </div>
  )
}
