import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import { FolderOpen } from 'lucide-react'
import { ProjectProvider, useProject } from '@/store/project'
import { describeError, type ResultsTab } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { JourneyBar } from './JourneyBar'
import { ProjectHeader } from './ProjectHeader'
import { ProjectLoadError } from './shared'
import { ProfilePanel } from './ProfilePanel'
import { PapersPanel } from './PapersPanel'
import { ChatResults } from './ChatResults'
import { WorkspaceDock, type WorkspaceDockHandle } from './WorkspaceDock'
import { parseChatCommand } from '@/lib/chatCommands'

const ChatPanel = lazy(() => import('./ChatPanel').then((module) => ({ default: module.ChatPanel })))

export function ProjectPage() {
  const { projectId = '' } = useParams()
  return <ProjectProvider key={projectId} projectId={projectId}><Frame /></ProjectProvider>
}

function Frame() {
  const { status, loadError, reload, bundle, sendMessage } = useProject()
  const location = useLocation()
  const replace = useNavigate()
  const started = useRef(false)
  const outlet = useOutletContext<WorkspaceContext | null>()
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') ?? ''
  const [error, setError] = useState('')
  const [activeTool, setActiveTool] = useState<ResultsTab | null>(null)
  const [selectedGapId, setSelectedGapId] = useState<string>()
  const dock = useRef<WorkspaceDockHandle>(null)
  const currentStage = bundle?.journey?.current ?? bundle?.project.currentStage
  const clarifying = currentStage === 'idea' || currentStage === 'clarify'
  const title = bundle?.project.title
  const originalIdea = bundle?.project.originalIdea
  const startIdea = useCallback(async () => {
    if (!originalIdea) return
    setError('')
    try { await sendMessage(originalIdea, undefined, true) }
    catch (e) { setError(describeError(e)) }
  }, [originalIdea, sendMessage])
  const setProjectTitle = outlet?.setProjectTitle
  const syncProjectTitle = outlet?.syncProjectTitle
  const currentProjectId = bundle?.project.id
  useEffect(() => {
    setProjectTitle?.(title ?? null)
    if (currentProjectId && title) syncProjectTitle?.(currentProjectId, title)
    return () => setProjectTitle?.(null)
  }, [setProjectTitle, syncProjectTitle, currentProjectId, title])

  useEffect(() => {
    if (!bundle || !location.state?.startClarification || started.current) return
    started.current = true
    replace(location.pathname + location.search, { replace: true, state: null })
    if (clarifying && !bundle.messages.length && !bundle.clarification?.pendingTurn) {
      void startIdea()
    }
  }, [bundle, clarifying, location, replace, startIdea])

  const navigate = (tab: ResultsTab | 'chat', focusContent?: boolean) => {
    if (tab !== 'chat') dock.current?.open(tab, focusContent)
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (tab === 'chat') next.delete('tab')
      else next.set('tab', tab)
      return next
    })
  }
  const send = async (text: string, verificationGapId?: string) => {
    setError('')
    const searching = parseChatCommand(text)?.tab === 'papers'
    try {
      const next = await sendMessage(text, verificationGapId, undefined, activeTool === 'gaps' ? selectedGapId : undefined)
      if (next && next !== 'chat' && !(searching && next === 'papers')) navigate(next)
    } catch (e) { setError(describeError(e)) }
  }

  if (status === 'error') return <ProjectLoadError message={loadError} onRetry={reload} />
  if (status === 'missing') return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center px-4 text-center">
      <FolderOpen aria-hidden size={32} className="text-ink-faint" />
      <h1 className="mt-4 font-display text-3xl text-ink">Project not found</h1>
      <p className="mt-1 text-sm text-ink-soft">It may have been deleted, or the link is wrong.</p>
      <Link to="/projects" className="btn-aurora mt-6 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold no-underline">Start a new project</Link>
    </div>
  )
  if (!bundle) return (
    <div aria-busy="true" aria-label="Loading project" className="mx-auto max-w-2xl space-y-3 p-6">
      <div className="skeleton h-6 w-1/2" /><div className="skeleton h-16" /><div className="skeleton h-16" />
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col pt-3">
      <ProjectHeader />
      {error && <p role="alert" className="mx-5 mb-2 rounded-lg bg-bad-bg px-3 py-2 text-sm text-bad">{error}</p>}
      {bundle.loadErrors?.chat && <p role="alert" className="mx-5 mb-2 rounded-lg bg-warn-bg px-3 py-2 text-sm text-warn">Chưa tải được lịch sử phân tích. Các tin nhắn đã lưu không bị xóa. <button type="button" onClick={() => window.location.reload()} className="font-semibold underline">Tải lại trang</button></p>}
      <WorkspaceDock ref={dock} requested={asked} onNavigate={navigate} onActiveTool={setActiveTool} toolbar={<JourneyBar onNavigate={navigate} />} renderTool={(tab) => (
        tab === 'profile' ? <aside id="research-profile" aria-label="Research profile">
          <ProfilePanel compact onAsk={send} onAutomaticSearch={() => { dock.current?.showChat(); navigate('chat') }} />
        </aside>
          : tab === 'papers' ? <section aria-label="Papers"><PapersPanel onAsk={send} onCompare={() => {
            navigate('chat')
            void send('Compare methods')
          }} /></section>
            : <section aria-label={`${tab === 'matrix' ? 'Compare' : tab === 'gaps' ? 'Gaps' : tab === 'directions' ? 'Directions' : 'Activity'} tools`}><ChatResults tab={tab} onAsk={send} onNavigate={navigate} onGapSelected={setSelectedGapId} /></section>
      )}>
          <Suspense fallback={<div aria-busy="true" aria-label="Loading conversation" className="skeleton m-4 h-24" />}>
            <ChatPanel onSend={send} onOpenTool={navigate} onStartIdea={clarifying ? startIdea : undefined} retryStart={!!error} />
          </Suspense>
      </WorkspaceDock>
    </div>
  )
}
