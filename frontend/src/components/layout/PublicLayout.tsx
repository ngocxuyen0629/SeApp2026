import { Link, Outlet, useLocation } from 'react-router-dom'
import clsx from 'clsx'
import { FlaskConical } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { HERO_BG } from '@/components/hero/constants'

const LINKS = [
  { href: '#journey', label: 'How it works' },
  { href: '#features', label: 'Features' },
  { href: '#principles', label: 'Principles' },
]

/** Header for signed-out pages. On the landing page it is dark so it melts into the hero. */
export function PublicLayout() {
  const { user } = useAuth()
  const landing = useLocation().pathname === '/'

  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-ink focus:shadow-pop">
        Skip to content
      </a>
      <header
        className={clsx('sticky top-0 z-40 border-b', landing ? 'on-dark border-white/10 text-white' : 'border-line bg-surface')}
        style={landing ? { background: HERO_BG } : undefined}>
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
          <Link to="/" className={clsx('flex items-center gap-2 rounded-md font-semibold no-underline', landing ? 'text-white' : 'text-ink')}>
            <span className="flex size-8 items-center justify-center rounded-md bg-brand text-white"><FlaskConical aria-hidden size={17} /></span>
            <span className="font-serif text-lg">SEApp</span>
          </Link>
          {landing && (
            <nav aria-label="Sections" className="ml-6 hidden items-center gap-1 md:flex">
              {LINKS.map((l) => (
                <a key={l.href} href={l.href} className="rounded-md px-3 py-2 text-sm text-white/75 no-underline transition-colors duration-150 hover:bg-white/10 hover:text-white">
                  {l.label}
                </a>
              ))}
            </nav>
          )}
          <div className="ml-auto flex items-center gap-2">
            {user ? (
              <Link to="/projects" className="inline-flex h-9 items-center rounded-full bg-peach px-5 text-sm font-semibold text-night no-underline transition-colors duration-200 hover:bg-pink">
                Open workspace
              </Link>
            ) : (
              <Link to="/login"
                className={clsx('inline-flex h-9 items-center rounded-full px-5 text-sm font-semibold no-underline transition-colors duration-200',
                  landing ? 'bg-peach text-night hover:bg-pink' : 'bg-brand text-white hover:bg-brand-hover')}>
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>
      <Outlet />
    </div>
  )
}
