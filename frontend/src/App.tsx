import { useEffect, useState } from 'react'
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom'
import { Compass } from 'lucide-react'
import { AuthProvider, useAuth } from '@/store/auth'
import { ToastProvider } from '@/components/Toast'
import { EmptyState } from '@/components/ui'
import { RequireAuth } from '@/components/RequireAuth'
import { Workspace } from '@/components/layout/Workspace'
import { PublicLayout } from '@/components/layout/PublicLayout'
import { ScrollToTop } from '@/components/layout/ScrollToTop'
import { LandingPage } from '@/features/landing/LandingPage'
import { LoginPage } from '@/features/auth/LoginPage'
import { RegisterPage } from '@/features/auth/RegisterPage'
import { HomePage } from '@/features/workspace/HomePage'
import { ProjectPage } from '@/features/workspace/ProjectPage'
import { EvidencePage } from '@/features/workspace/EvidencePage'
import { EvidencePdfPage } from '@/features/workspace/pdf/EvidencePdfPage'
import { useDocumentTitle } from '@/lib/useDocumentTitle'

export default function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <AuthProvider>
        <ToastProvider>
          <Routes>
            {/* Public: landing page and sign-in */}
            {/* Sample mode: made-up data in memory, no backend or sign-in needed */}
            <Route path="demo" element={<DemoEntry />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route element={<PublicLayout />}>
              <Route index element={<LandingPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>

            {/* Workspace: signed-in users only */}
            <Route element={<RequireAuth />}>
              <Route path="projects/:projectId/evidence/:evidenceId/pdf" element={<EvidencePdfPage />} />
              <Route element={<Workspace />}>
                <Route path="projects" element={<HomePage />} />
                <Route path="projects/:projectId" element={<ProjectPage />} />
                <Route path="projects/:projectId/evidence" element={<EvidencePage />} />
              </Route>
            </Route>
          </Routes>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}

/** Turns on sample mode, then opens the workspace once the sample user counts as signed in. */
function DemoEntry() {
  const { enterSample } = useAuth()
  const [entered, setEntered] = useState(false)
  useEffect(() => { enterSample(); setEntered(true) }, [enterSample])
  return entered ? <Navigate to="/projects" replace /> : null
}

function NotFound() {
  useDocumentTitle('Page not found — Scholia')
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
