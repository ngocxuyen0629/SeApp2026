import { Link, Outlet, useNavigate } from 'react-router-dom'
import { FlaskConical, LogOut } from 'lucide-react'
import { useAuth } from '@/store/auth'

/** Frame for the signed-in workspace. */
export function AppShell() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()

  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:shadow-pop">
        Skip to content
      </a>
      <header className="sticky top-0 z-40 border-b border-line bg-surface/95 backdrop-blur">
        <div className="flex h-14 items-center gap-3 px-4 lg:px-6">
          <Link to="/projects" className="flex items-center gap-2 rounded-md font-semibold text-ink no-underline">
            <span className="flex size-8 items-center justify-center rounded-md bg-brand text-white">
              <FlaskConical aria-hidden size={17} />
            </span>
            <span className="font-serif text-lg">SEApp</span>
            <span className="hidden text-sm font-normal text-ink-faint sm:inline">Research Discovery</span>
          </Link>
          <span className="ml-auto hidden rounded-sm bg-warn-bg px-2 py-0.5 text-xs font-medium text-warn sm:inline"
            title="All papers, authors and DOIs are fictional samples. No backend is connected.">
            Demo data
          </span>
          {user && (
            <div className="ml-auto flex items-center gap-2 sm:ml-0">
              <span className="hidden max-w-48 truncate text-sm text-ink-soft md:inline" title={user.email}>{user.name}</span>
              <button type="button" onClick={() => { signOut(); navigate('/') }}
                className="inline-flex h-10 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-ink-soft transition-colors duration-150 hover:bg-sunken hover:text-ink">
                <LogOut aria-hidden size={16} /> Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <Outlet />
    </div>
  )
}
