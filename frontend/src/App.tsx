import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import { Compass } from 'lucide-react'
import { AuthProvider, useAuth } from '@/store/auth'
import { ToastProvider } from '@/components/Toast'
import { EmptyState } from '@/components/ui'
import { RequireAuth } from '@/components/RequireAuth'
import { AppShell } from '@/components/layout/AppShell'
import { PublicLayout } from '@/components/layout/PublicLayout'
import { ProjectLayout } from '@/components/layout/ProjectLayout'
import { ScrollToTop } from '@/components/layout/ScrollToTop'
import { LandingPage } from '@/features/landing/LandingPage'
import { LoginPage } from '@/features/auth/LoginPage'
import { RegisterPage } from '@/features/auth/RegisterPage'
import { ProjectsPage } from '@/features/projects/ProjectsPage'
import { OverviewPage } from '@/features/projects/OverviewPage'
import { ClarifyPage } from '@/features/clarification/ClarifyPage'
import { PapersPage } from '@/features/papers/PapersPage'
import { ReaderPage } from '@/features/papers/ReaderPage'
import { MatrixPage } from '@/features/matrix/MatrixPage'
import { GapsPage } from '@/features/gaps/GapsPage'
import { DirectionsPage } from '@/features/directions/DirectionsPage'

export default function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <AuthProvider>
        <ToastProvider>
          <Routes>
            {/* Public: landing page and sign-in */}
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route element={<PublicLayout />}>
              <Route index element={<LandingPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>

            {/* Workspace: signed-in users only */}
            <Route element={<RequireAuth />}>
              <Route element={<AppShell />}>
                <Route path="projects" element={<ProjectsPage />} />
                <Route path="projects/:projectId" element={<ProjectLayout />}>
                  <Route index element={<OverviewPage />} />
                  <Route path="clarify" element={<ClarifyPage />} />
                  <Route path="papers" element={<PapersPage />} />
                  <Route path="papers/:paperId" element={<ReaderPage />} />
                  <Route path="matrix" element={<MatrixPage />} />
                  <Route path="gaps" element={<GapsPage />} />
                  <Route path="directions" element={<DirectionsPage />} />
                </Route>
              </Route>
            </Route>
          </Routes>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}

function NotFound() {
  const { user } = useAuth()
  return (
    <main id="main" className="mx-auto w-full max-w-xl px-4 py-16">
      <EmptyState icon={Compass} title="Page not found"
        action={<Link to={user ? '/projects' : '/'}>{user ? 'Go to your projects' : 'Back to the home page'}</Link>}>
        The link may be outdated.
      </EmptyState>
    </main>
  )
}
