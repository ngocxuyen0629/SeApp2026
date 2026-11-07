import clsx from 'clsx'
import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { Tone } from '@/lib/labels'

const TONE: Record<Tone, string> = {
  ok: 'bg-ok-bg text-ok',
  warn: 'bg-warn-bg text-warn',
  bad: 'bg-bad-bg text-bad',
  info: 'bg-info-bg text-info',
  neutral: 'bg-neutral-bg text-neutral',
  brand: 'bg-brand-soft text-brand',
}

export function Badge({ tone = 'neutral', icon: Icon, children, title, className }: {
  tone?: Tone; icon?: LucideIcon; children: ReactNode; title?: string; className?: string
}) {
  return (
    <span title={title} className={clsx(
      'inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium whitespace-nowrap', TONE[tone], className)}>
      {Icon && <Icon aria-hidden size={12} strokeWidth={2.25} />}
      {children}
    </span>
  )
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
const VARIANT: Record<Variant, string> = {
  primary: 'bg-brand text-white hover:bg-brand-hover border-transparent',
  secondary: 'bg-surface text-ink border-line-strong hover:bg-sunken',
  ghost: 'bg-transparent text-ink-soft border-transparent hover:bg-sunken hover:text-ink',
  danger: 'bg-surface text-bad border-line-strong hover:bg-bad-bg',
}

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant; size?: 'sm' | 'md'; icon?: LucideIcon; pressed?: boolean
}>(function Button({ variant = 'secondary', size = 'md', icon: Icon, pressed, className, children, type = 'button', ...rest }, ref) {
  return (
    <button ref={ref} type={type} aria-pressed={pressed}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-md border font-medium transition-[background-color,color,border-color,transform,box-shadow] duration-200 active:scale-[0.97]',
        'disabled:opacity-50 disabled:pointer-events-none [&_svg.lucide-loader-circle]:animate-spin',
        // Touch screens get 44px targets; mouse users keep the denser size.
        size === 'sm' ? 'h-8 px-2.5 text-sm pointer-coarse:h-11' : 'h-10 px-3.5 text-sm pointer-coarse:h-11',
        VARIANT[variant],
        pressed && 'ring-2 ring-brand/30 bg-brand-soft text-brand border-brand/40',
        className)}
      {...rest}>
      {Icon && <Icon aria-hidden size={size === 'sm' ? 15 : 16} />}
      {children}
    </button>
  )
})

export function IconButton({ label, icon: Icon, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string; icon: LucideIcon
}) {
  return (
    <button type="button" aria-label={label} title={label}
      className={clsx('inline-flex size-10 pointer-coarse:size-11 items-center justify-center rounded-md text-ink-soft transition-colors duration-150 hover:bg-sunken hover:text-ink disabled:opacity-40', className)}
      {...rest}>
      <Icon aria-hidden size={18} />
    </button>
  )
}

export function EmptyState({ icon: Icon, title, children, action }: {
  icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line-strong bg-surface px-6 py-10 text-center">
      <Icon aria-hidden size={28} className="text-ink-faint" />
      <h3 className="mt-3">{title}</h3>
      {children && <div className="mt-1 max-w-md text-sm text-ink-soft">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Card({ className, children, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section className={clsx('rounded-lg border border-line bg-surface', className)} {...rest}>{children}</section>
}

/** 1–5 score as filled pips plus the number, so it never relies on color alone. */
export function ScorePips({ value, label }: { value: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" role="img" aria-label={`${label}: ${value} out of 5`}>
      <span aria-hidden className="flex gap-0.5">
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={clsx('h-2 w-3.5 rounded-[2px]', i <= value ? 'bg-brand' : 'bg-line')} />
        ))}
      </span>
      <span aria-hidden className="tabular text-sm font-semibold">{value}</span>
    </span>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={clsx('skeleton', className)} />
}

export function PageHeader({ eyebrow, title, children, actions }: {
  eyebrow?: string; title: string; children?: ReactNode; actions?: ReactNode
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 max-w-3xl">
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 className="mt-0.5 text-balance">{title}</h1>
        {children && <div className="mt-1.5 text-sm text-ink-soft">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  )
}
