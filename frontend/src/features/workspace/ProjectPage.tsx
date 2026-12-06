import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import { Check, ChevronDown, FolderOpen, X } from 'lucide-react'
import { ProjectProvider, useProject } from '@/store/project'
import type { ChatMessage } from '@/types'
import { describeError, type ResultsTab } from '@/api/client'
import type { WorkspaceContext } from '@/components/layout/Workspace'
import { JourneyBar } from './JourneyBar'
import { ProjectHeader } from './ProjectHeader'
import { ProjectLoadError } from './shared'
import { ProfilePanel } from './ProfilePanel'
import { PapersPanel } from './PapersPanel'
import { ChatResults } from './ChatResults'
import { EvidenceView } from './EvidencePage'
import { OverviewPanel } from './OverviewPanel'
import { DEFAULT_VIEW, DOCK_LABELS, WorkspaceDock, type WorkspaceDockHandle } from './WorkspaceDock'
import { useDocumentTitle } from '@/lib/useDocumentTitle'
import { AgentText } from './AgentText'

/**
 * The view to open when the address names none: Overview. A new project that is about to ask its first clarifying
 * question opens on Clarify instead, where that question appears.
 */
function openingTab(startingClarification: boolean): ResultsTab {
  return startingClarification ? 'profile' : DEFAULT_VIEW
}

/** The tab where a workflow command's results land, so a suggested reply opens it while the step runs. */
const COMMAND_TAB: Record<string, ResultsTab> = {
  'Find papers': 'papers',
  'Compare methods': 'matrix',
  'Show research gaps': 'gaps',
  'Suggest directions': 'directions',
}

const ChatPanel = lazy(() => import('./ChatPanel').then((module) => ({ default: module.ChatPanel })))

export function ProjectPage() {
  const { projectId = '' } = useParams()
  return <ProjectProvider key={projectId} projectId={projectId}><Frame /></ProjectProvider>
}

function Frame() {
  const { status, loadError, reload, bundle, sendMessage, thinking, liveReply, automaticSearchError, retryAutomaticSearch } = useProject()
  const location = useLocation()
  const replace = useNavigate()
  const started = useRef(false)
  const outlet = useOutletContext<WorkspaceContext | null>()
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') ?? ''
  // Fixed when the project first loads, so the view does not jump as the journey moves on during the visit; an
  // explicit ?tab= always wins, and the default itself is never written into the address.
  const initialTab = useRef<ResultsTab>(undefined)
  if (bundle && !initialTab.current) initialTab.current = openingTab(!!location.state?.startClarification)
  const defaultTab = initialTab.current ?? DEFAULT_VIEW
  // Each message belongs to the tab where its step runs, and shows only there.
  const [error, setError] = useState<{ tab: ResultsTab; text: string }>()
  const [notice, setNotice] = useState<{ tab: ResultsTab; message: ChatMessage }>()
  const [stepTab, setStepTab] = useState<ResultsTab>('papers')
  const [activeTool, setActiveTool] = useState<ResultsTab>(DEFAULT_VIEW)
  // The tab on screen, updated as soon as a tab is opened (before the dock reports it back).
  const activeToolRef = useRef(activeTool)
  const [selectedGapId, setSelectedGapId] = useState<string>()
  const dock = useRef<WorkspaceDockHandle>(null)
  const currentStage = bundle?.journey?.current ?? bundle?.project.currentStage
  const clarifying = currentStage === 'idea' || currentStage === 'clarify'
  const title = bundle?.project.title
  const originalIdea = bundle?.project.originalIdea
  const startIdea = useCallback(async () => {
    if (!originalIdea) return
    setError(undefined)
    try { await sendMessage(originalIdea, undefined, true) }
    catch (e) { setError({ tab: 'profile', text: describeError(e) }) }
  }, [originalIdea, sendMessage])
  useDocumentTitle(status === 'error' ? 'Project could not be loaded — Scholia'
    : status === 'missing' ? 'Project not found — Scholia'
      : !bundle ? 'Loading project — Scholia'
        : `${DOCK_LABELS[activeTool] ?? 'Project'} · ${bundle.project.title} — Scholia`)
  const setProjectTitle = outlet?.setProjectTitle
  const setProjectTab = outlet?.setProjectTab
  const onActiveTool = useCallback((tab: ResultsTab) => {
    activeToolRef.current = tab
    setActiveTool(tab)
    setProjectTab?.(tab ?? null)
  }, [setProjectTab])
  useEffect(() => () => setProjectTab?.(null), [setProjectTab])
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

  const navigate = (tab: ResultsTab, focusContent?: boolean) => {
    activeToolRef.current = tab
    dock.current?.open(tab, focusContent)
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (tab === defaultTab) next.delete('tab')
      else next.set('tab', tab)
      return next
    })
  }
  /**
   * Sends a clarification answer, or runs a workflow step. A step opens `target` first so its progress shows where its
   * results will land; its reply is not shown in the chat, so a reply without a saved result shows as a notice. The
   * result tab opens only if the user is still on the tab where the step started; otherwise its marker and notice
   * are enough.
   */
  const send = async (text: string, verificationGapId?: string, target?: ResultsTab) => {
    const tab = target ?? activeToolRef.current
    setError(undefined)
    setNotice(undefined)
    setStepTab(tab)
    if (target) navigate(target)
    try {
      const reply = await sendMessage(text, verificationGapId, undefined, activeTool === 'gaps' ? selectedGapId : undefined, () => {
        setStepTab('papers')
        if (activeToolRef.current === 'profile') navigate('papers')
      })
      if (!reply || reply.message.clarification) return
      const landed = reply.tab ?? tab
      if (landed !== activeToolRef.current && activeToolRef.current === tab) navigate(landed)
      if (!reply.message.resultTab) setNotice({ tab: landed, message: reply.message })
    } catch (e) { setError({ tab, text: describeError(e) }) }
  }
  const clarifyingChat = !!bundle && bundle.project.stages?.find((s) => s.id === 'clarify')?.status !== 'completed'
  const stepProgress = thinking && liveReply && liveReply.scope !== 'clarification' && !clarifyingChat ? liveReply : undefined
  /** Progress, failure and plain replies of a step, shown at the top of that step's own tab. */
  const stepMessages = (tab: ResultsTab) => <>
    {error?.tab === tab && <p role="alert" className="mb-3 rounded-lg bg-bad-bg px-3 py-2 text-sm text-bad">{error.text}</p>}
    {stepProgress && stepTab === tab && <StepProgress status={stepProgress.status} steps={stepProgress.steps} />}
    {tab === 'papers' && automaticSearchError && !thinking && <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <p className="min-w-0 flex-1">{automaticSearchError}</p>
      <button type="button" onClick={() => void retryAutomaticSearch()}
        className="min-h-9 rounded-lg border border-line px-3 text-brand hover:bg-sunken">Retry paper search</button>
    </div>}
    {notice?.tab === tab && !thinking && <div role="status" className="mb-3 flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <AgentText text={notice.message.text} evidenceReferences={notice.message.evidenceReferences} />
        {!!notice.message.options?.length && <ul className="mt-2 flex flex-wrap gap-2" aria-label="Suggested replies">
          {notice.message.options.map((option) => <li key={option} className="max-w-full">
            <button type="button" onClick={() => void send(option, undefined, COMMAND_TAB[option])}
              className="min-h-10 whitespace-pre-wrap break-words rounded-lg border border-brand/30 bg-brand-soft px-3 py-1 text-left text-xs font-medium text-brand hover:underline">{option}</button>
          </li>)}
        </ul>}
      </div>
      <button type="button" aria-label="Dismiss message" onClick={() => setNotice(undefined)} className="rounded p-1 text-ink-faint hover:text-ink"><X aria-hidden size={14} /></button>
    </div>}
  </>

  if (status === 'error') return <ProjectLoadError message={loadError} onRetry={reload} />
  if (status === 'missing') return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center px-4 text-center">
      <FolderOpen aria-hidden size={32} className="text-ink-faint" />
      <h1 className="mt-4 font-display text-3xl text-ink">Project not found</h1>
      <p className="mt-1 text-sm text-ink-soft">It may have been deleted, or the link is wrong.</p>
      <Link to="/projects" className="btn-aurora mt-6 inline-flex h-11 items-center rounded-full px-6 text-sm font-semibold no-underline">Back to your projects</Link>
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
      {bundle.loadErrors?.chat && <p role="alert" className="mx-5 mb-2 rounded-lg bg-warn-bg px-3 py-2 text-sm text-warn">The analysis history could not be loaded. Saved messages have not been deleted. <button type="button" onClick={() => window.location.reload()} className="font-semibold underline">Reload page</button></p>}
      <WorkspaceDock ref={dock} requested={asked || defaultTab} journey={bundle.journey} onNavigate={navigate} onActiveTool={onActiveTool} toolbar={<><JourneyBar /><div id="project-actions" className="relative shrink-0" /></>} renderTool={(tab) => (
        tab === 'profile' ? <div className="understand-split">
          <section aria-label="Chat" className="understand-chat">
            {(error?.tab === 'profile' || (notice?.tab === 'profile' && !thinking) || (!!stepProgress && stepTab === 'profile'))
              && <div className="px-4 pt-3">{stepMessages('profile')}</div>}
            <Suspense fallback={<div aria-busy="true" aria-label="Loading conversation" className="skeleton m-4 h-24" />}>
              <ChatPanel onSend={send} onStartIdea={clarifying ? startIdea : undefined} retryStart={error?.tab === 'profile'} />
            </Suspense>
          </section>
          <aside id="research-profile" aria-label="Research profile" className="understand-profile">
            <ProfilePanel compact onAsk={(text) => send(text, undefined, COMMAND_TAB[text])} onAutomaticSearch={() => { setStepTab('papers'); navigate('papers') }} onGoTo={(t) => navigate(t)} />
          </aside>
        </div>
          : tab === 'overview' ? <section aria-label="Overview tools"><OverviewPanel onNavigate={(t) => navigate(t)} /></section>
          : tab === 'evidence' ? <section aria-label="Evidence tools"><EvidenceView embedded /></section>
          : tab === 'papers' ? <section aria-label="Papers">{stepMessages('papers')}<PapersPanel onAsk={send} onCompare={() => void send('Compare methods', undefined, 'matrix')} /></section>
            : <section aria-label={`${tab === 'matrix' ? 'Compare' : tab === 'gaps' ? 'Gaps' : tab === 'directions' ? 'Directions' : 'Activity'} tools`}>{stepMessages(tab)}<ChatResults tab={tab} onAsk={send} onNavigate={navigate} onGapSelected={setSelectedGapId} /></section>
      )} />
    </div>
  )
}

/** What a running workflow step is doing; its result lands in that step's own tab. */
function StepProgress({ status, steps }: { status: string; steps: string[] }) {
  return <div className="mb-3 rounded-lg border border-brand/20 bg-brand-soft px-3 py-2 text-sm">
    <div role="status" className="flex items-center gap-2 font-medium text-brand">
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-brand motion-safe:animate-pulse" />
      {status}
    </div>
    {steps.length > 1 && <details className="group mt-1 text-xs text-ink-soft">
      <summary className="inline-flex cursor-pointer items-center gap-1 rounded py-1">
        <ChevronDown aria-hidden="true" size={12} className="group-open:rotate-180" />Steps completed so far
      </summary>
      <ol className="mt-1 space-y-1">
        {steps.slice(0, -1).map((step, index) => <li key={index} className="flex items-center gap-2"><Check aria-hidden="true" className="size-3 shrink-0" />{step}</li>)}
      </ol>
    </details>}
  </div>
}
