import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import {
  advanceStage, askAgent, cancelClarification as cancelClarificationApi, confirmProfile, describeError, getProject, patchPaper, persistDirection,
  retryClarification as retryClarificationApi, selectDirection,
  searchAfterClarification, type AgentUpdate, type ResultsTab,
} from '@/api/client'
import { useFallbackToast } from '@/components/Toast'
import { JOURNEY } from '@/lib/progress'
import { formatSearchQueries } from '@/lib/searchQueries'
import type { ChatMessage, Direction, Paper, ProjectBundle, StageId } from '@/types'

/** Window event (detail: project id) sent after a project is renamed outside its own page. */
export const PROJECT_RENAMED_EVENT = 'seapp:project-renamed'

type Action =
  | { type: 'loading' }
  | { type: 'load-failed' }
  | { type: 'loaded'; bundle: ProjectBundle | null }
  /** Fresh server data, but the conversation on screen stays (it already includes the newest turn). */
  | { type: 'refreshed'; bundle: ProjectBundle | null }
  | { type: 'paper'; id: string; patch: Partial<Pick<Paper, 'selection' | 'readStatus'>> }
  | { type: 'direction'; id: string; selection: Direction['selection'] }
  | { type: 'message'; message: ChatMessage }
  | { type: 'discard-message'; id: string }
  | { type: 'tag-message'; id: string; clarification: boolean }
  | { type: 'automatic-search-completed' }
  | { type: 'thinking'; value: boolean }
  | { type: 'agent-update'; update: AgentUpdate }

interface LiveReply { scope?: 'clarification' | 'workflow'; status: string; steps: string[]; text: string }

interface State {
  status: 'loading' | 'ready' | 'missing' | 'error'
  bundle: ProjectBundle | null
  thinking: boolean
  liveReply?: LiveReply
  paperAnalysisProgress?: Record<string, { steps: string[]; running: boolean; error?: boolean }>
}

function reducer(state: State, a: Action): State {
  if (a.type === 'loading') return { status: 'loading', bundle: null, thinking: false }
  if (a.type === 'load-failed') return { status: 'error', bundle: null, thinking: false }
  if (a.type === 'loaded') return { status: a.bundle ? 'ready' : 'missing', bundle: a.bundle, thinking: false }
  if (a.type === 'thinking') return {
    ...state, thinking: a.value, liveReply: !a.value && state.liveReply?.scope === 'workflow' ? state.liveReply : undefined,
  }
  if (a.type === 'agent-update') {
    const { update } = a
    if (update.type === 'paper-analysis-status' || update.type === 'paper-analysis-saved') {
      const bundle = state.bundle
      if (!bundle || bundle.project.id !== update.projectId) return state
      const paperId = update.type === 'paper-analysis-status' ? update.paperId : update.analysis.paperId
      const previous = state.paperAnalysisProgress?.[paperId]?.steps ?? []
      if (update.type === 'paper-analysis-status') {
        if (!update.start && !update.failed && previous.at(-1) === update.text) return state
        const steps = update.start ? [update.text] : [...previous, update.text]
        return { ...state, paperAnalysisProgress: {
          ...state.paperAnalysisProgress, [paperId]: { steps, running: !update.failed, error: update.failed },
        } }
      }
      const { analysis, evidence } = update
      return { ...state, paperAnalysisProgress: {
        ...state.paperAnalysisProgress, [paperId]: { steps: [...previous, 'Analysis saved'], running: false },
      }, bundle: {
        ...bundle,
        analyses: [...bundle.analyses.filter((item) => item.paperId !== analysis.paperId), analysis],
        evidence: [...bundle.evidence.filter((item) => item.paperId !== analysis.paperId), ...evidence],
      } }
    }
    const previous = state.liveReply ?? { status: '', steps: [], text: '' }
    if (update.type === 'status' && previous.status === update.text && previous.scope === update.scope) return state
    const liveReply = update.type === 'status'
      ? { ...previous, scope: update.scope, status: update.text, steps: [...previous.steps, update.text] }
      : { ...previous, text: update.type === 'reset' ? '' : previous.text + update.delta }
    return { ...state, liveReply }
  }
  const b = state.bundle
  if (a.type === 'refreshed') {
    if (!a.bundle) return state
    return { ...state, status: 'ready', bundle: { ...a.bundle, messages: b?.messages ?? a.bundle.messages } }
  }
  if (!b) return state
  switch (a.type) {
    case 'automatic-search-completed':
      return { ...state, bundle: { ...b, automaticSearchCompleted: true } }
    case 'paper':
      return { ...state, bundle: { ...b, papers: b.papers.map((p) => (p.id === a.id ? { ...p, ...a.patch } : p)) } }
    case 'direction':
      return { ...state, bundle: { ...b, directions: b.directions.map((d) => {
        if (d.id === a.id) return { ...d, selection: a.selection }
        return a.selection === 'selected' && d.selection === 'selected' ? { ...d, selection: 'proposed' } : d
      }) } }
    case 'message':
      return { ...state, liveReply: state.liveReply?.scope === 'workflow' ? state.liveReply : undefined,
        bundle: { ...b, messages: [...b.messages, a.message] } }
    case 'discard-message':
      return { ...state, bundle: { ...b, messages: b.messages.filter((message) => message.id !== a.id) } }
    case 'tag-message':
      return { ...state, bundle: { ...b, messages: b.messages.map((message) => message.id === a.id ? { ...message, clarification: a.clarification } : message) } }
  }
}

interface ProjectApi {
  status: State['status']
  /** Why the first load failed (status 'error'); a failed load is not a missing project. */
  loadError?: string
  /** Tries the first load again after it failed. */
  reload: () => void
  bundle: ProjectBundle | null
  thinking: boolean
  liveReply?: LiveReply
  paperAnalysisProgress?: State['paperAnalysisProgress']
  updatePaper: (id: string, patch: Partial<Pick<Paper, 'selection' | 'readStatus'>>) => void
  setDirection: (id: string, selection: Direction['selection']) => Promise<void>
  /** Marks every unfinished step up to `through` done, stopping at the first one the server does not allow. */
  completeSteps: (through: StageId) => Promise<void>
  /** Re-reads the project from the server, keeping the conversation on screen. Call after any change made outside the store. */
  refresh: () => Promise<void>
  /** Records the user's verdict on a gap and refreshes the project (stage progress changes with it). */
  retryClarification: (clientTurnId: string) => Promise<void>
  cancelClarification: () => Promise<void>
  confirmProfileAndSearch: (version: number, onSearchStart: () => void) => Promise<void>
  profilePaperSearch?: { query: string; id?: string }
  automaticSearchError?: string
  retryAutomaticSearch: () => Promise<void>
  /**
   * Sends a clarification answer or runs a workflow step. Resolves with the reply and the tab its results belong to;
   * the request and reply are tagged so only clarification turns show in the chat.
   */
  sendMessage: (text: string, verificationGapId?: string, initialIdea?: boolean,
    onSearchStart?: () => void) => Promise<SentReply | undefined>
}

export interface SentReply { message: ChatMessage; tab?: ResultsTab }

const Ctx = createContext<ProjectApi | null>(null)

export function ProjectProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const notifyFallback = useFallbackToast()
  const [state, dispatch] = useReducer(reducer, { status: 'loading', bundle: null, thinking: false })
  const agentUpdates = useCallback(() => {
    let fallbackNotified = false
    return (update: AgentUpdate) => {
      if (!fallbackNotified && 'fallback' in update && update.fallback) {
        notifyFallback()
        fallbackNotified = true
      }
      dispatch({ type: 'agent-update', update })
    }
  }, [notifyFallback])
  const bundleRef = useRef<ProjectBundle | null>(null)
  bundleRef.current = state.bundle
  const automaticSearchInProgress = useRef(false)
  const confirmationInProgress = useRef(false)
  const [automaticSearchError, setAutomaticSearchError] = useState<string>()
  const [profilePaperSearch, setProfilePaperSearch] = useState<ProjectApi['profilePaperSearch']>()

  const [loadError, setLoadError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    let live = true
    dispatch({ type: 'loading' })
    setLoadError(undefined)
    getProject(projectId).then((bundle) => live && dispatch({ type: 'loaded', bundle }))
      .catch((error) => { if (live) { setLoadError(describeError(error)); dispatch({ type: 'load-failed' }) } })
    return () => { live = false }
  }, [projectId, attempt])
  const { status } = state

  const refreshBundle = useCallback(async () => {
    try {
      const bundle = await getProject(projectId)
      dispatch({ type: 'refreshed', bundle })
      return bundle
    } catch { /* keep what is on screen */ }
  }, [projectId])
  const refresh = useCallback(async () => { await refreshBundle() }, [refreshBundle])
  // A rename from the sidebar menu: reload so the open page shows the new title.
  useEffect(() => {
    const onRenamed = (e: Event) => { if ((e as CustomEvent<string>).detail === projectId) void refresh() }
    window.addEventListener(PROJECT_RENAMED_EVENT, onRenamed)
    return () => window.removeEventListener(PROJECT_RENAMED_EVENT, onRenamed)
  }, [projectId, refresh])

  const runAutomaticSearch = useCallback(async (bundle: ProjectBundle) => {
    if (automaticSearchInProgress.current) return
    automaticSearchInProgress.current = true
    setAutomaticSearchError(undefined)
    const clarification = bundle.clarification
    const planned = clarification?.keywordState !== 'STALE' && clarification?.keywordState !== 'MISSING'
      ? clarification?.searchQueries : undefined
    const query = (planned?.length ? formatSearchQueries(planned) : clarification?.searchQuery?.trim()) || bundle.project.originalIdea
    setProfilePaperSearch({ query })
    dispatch({ type: 'thinking', value: true })
    try {
      const result = await searchAfterClarification(bundle, agentUpdates())
      if (result?.id) setProfilePaperSearch({ query: result.query ?? query, id: result.id })
      dispatch({ type: 'agent-update', update: { type: 'status', scope: 'workflow', text: 'Loading search results…' } })
      await refresh()
      dispatch({ type: 'automatic-search-completed' })
    } catch (error) {
      setAutomaticSearchError(describeError(error))
    } finally {
      automaticSearchInProgress.current = false
      dispatch({ type: 'thinking', value: false })
    }
  }, [agentUpdates, refresh])

  const confirmProfileAndSearch = useCallback<ProjectApi['confirmProfileAndSearch']>(async (version, onSearchStart) => {
    const before = bundleRef.current
    if (!before || confirmationInProgress.current) return
    confirmationInProgress.current = true
    dispatch({ type: 'thinking', value: true })
    try {
      await confirmProfile(projectId, version, true)
      const latest = await getProject(projectId)
      if (!latest) return
      dispatch({ type: 'refreshed', bundle: latest })
      const wasInPapers = (before.journey?.current ?? before.project.currentStage) === 'literature'
      const shouldSearch = (latest.automaticSearchRequested && !latest.automaticSearchCompleted)
        || (wasInPapers && latest.profileMeta?.searchReady)
      if (shouldSearch) {
        onSearchStart()
        await runAutomaticSearch(latest)
      } else if (wasInPapers) {
        onSearchStart()
      }
    } finally {
      confirmationInProgress.current = false
      dispatch({ type: 'thinking', value: false })
    }
  }, [projectId, runAutomaticSearch])

  const retryAutomaticSearch = useCallback(async () => {
    if (bundleRef.current) await runAutomaticSearch(bundleRef.current)
  }, [runAutomaticSearch])

  const automaticSearchNotice = automaticSearchError ?? (!state.thinking && state.bundle?.automaticSearchRequested
    && state.bundle.automaticSearchCompleted === false
    ? 'The automatic paper search did not finish.' : undefined)

  const updatePaper = useCallback<ProjectApi['updatePaper']>((id, patch) => {
    const before = bundleRef.current?.papers.find((p) => p.id === id)
    dispatch({ type: 'paper', id, patch })
    // Optimistic: roll back if the server rejects the change. Selecting a paper can complete a journey stage.
    patchPaper(projectId, id, patch).then(refresh, () => {
      if (before) dispatch({ type: 'paper', id, patch: { selection: before.selection, readStatus: before.readStatus } })
      if (patch.selection === 'selected') void refresh()
    })
  }, [projectId, refresh])

  const finishSteps = useCallback(async (through: StageId, from: ProjectBundle | null | undefined) => {
    let journey = from?.journey
    let advanced = false
    try {
      for (const id of JOURNEY.slice(0, JOURNEY.indexOf(through) + 1)) {
        const step = journey?.steps.find((s) => s.id === id)
        if (step?.status === 'completed') continue
        // Clarify also needs a confirmed profile, which the server's own check does not require.
        if (!step?.canComplete || (id === 'clarify' && from?.profileMeta?.status !== 'CLARIFIED')) break
        journey = await advanceStage(projectId, id)
        advanced = true
      }
    } finally {
      if (advanced) await refresh()
    }
  }, [projectId, refresh])
  const completeSteps = useCallback<ProjectApi['completeSteps']>((through) => finishSteps(through, bundleRef.current), [finishSteps])

  const setDirection = useCallback<ProjectApi['setDirection']>(async (id, selection) => {
    const direction = bundleRef.current?.directions.find((d) => d.id === id)
    if (direction?.source === 'verification' && selection !== 'dismissed') await persistDirection(projectId, id, selection === 'selected')
    else await selectDirection(projectId, id, selection)
    dispatch({ type: 'direction', id, selection })
    const latest = await refreshBundle()
    // Choosing a direction ends the journey. The choice is already saved, so a failed tick is not a failed choice.
    if (selection === 'selected') await finishSteps('direction', latest).catch(() => undefined)
  }, [projectId, refreshBundle, finishSteps])

  const reloadClarification = useCallback(async () => {
    dispatch({ type: 'loaded', bundle: await getProject(projectId) })
  }, [projectId])

  const retryClarification = useCallback<ProjectApi['retryClarification']>(async (clientTurnId) => {
    dispatch({ type: 'thinking', value: true })
    try {
      dispatch({ type: 'agent-update', update: { type: 'status', scope: 'clarification', text: 'Resuming the previous clarification turn…' } })
      await retryClarificationApi(projectId, clientTurnId, undefined, agentUpdates())
      await reloadClarification()
    } catch (error) {
      await reloadClarification().catch(() => {})
      throw error
    } finally {
      dispatch({ type: 'thinking', value: false })
    }
  }, [agentUpdates, projectId, reloadClarification])

  const cancelClarification = useCallback<ProjectApi['cancelClarification']>(async () => {
    dispatch({ type: 'thinking', value: true })
    try {
      dispatch({ type: 'agent-update', update: { type: 'status', text: 'Cancelling the previous clarification turn…' } })
      await cancelClarificationApi(projectId)
      await reloadClarification()
    } finally {
      dispatch({ type: 'thinking', value: false })
    }
  }, [projectId, reloadClarification])

  const sendMessage = useCallback<ProjectApi['sendMessage']>(async (text, verificationGapId, initialIdea, onSearchStart) => {
    const b = bundleRef.current
    if (!b) return undefined
    const user: ChatMessage = { id: `u${Date.now()}`, role: 'user', text }
    const forward = agentUpdates()
    let streamedSteps: string[] = []
    dispatch({ type: 'message', message: user })
    dispatch({ type: 'thinking', value: true })
    try {
      const reply = await askAgent(b, text, verificationGapId, (update) => {
        if (update.type === 'status') {
          const cleaned = update.text.trim()
          if (cleaned && streamedSteps[streamedSteps.length - 1] !== cleaned) {
            streamedSteps = [...streamedSteps.slice(-49), cleaned]
          }
        }
        forward(update)
      }, initialIdea)
      const clarification = !!reply.message.clarification
      const message = clarification && !reply.message.steps?.length && streamedSteps.length
        ? { ...reply.message, steps: streamedSteps }
        : reply.message
      if (clarification) {
        dispatch({ type: 'tag-message', id: user.id, clarification })
        dispatch({ type: 'message', message })
      } else dispatch({ type: 'discard-message', id: user.id })
      if (reply.reload) {
        const latest = await refreshBundle()
        if (clarification && !b.automaticSearchRequested && latest?.automaticSearchRequested
            && !latest.automaticSearchCompleted) {
          onSearchStart?.()
          await runAutomaticSearch(latest)
        }
      }
      return { message, tab: reply.tab }
    } catch (error) {
      // Clarification answers report failures as replies; a thrown error belongs to a workflow step.
      dispatch({ type: 'discard-message', id: user.id })
      if (initialIdea) {
        const latest = await getProject(projectId).catch(() => null)
        if (latest) dispatch({ type: 'loaded', bundle: latest })
      }
      throw error
    } finally {
      dispatch({ type: 'thinking', value: false })
    }
  }, [agentUpdates, projectId, refreshBundle, runAutomaticSearch])

  const api = useMemo<ProjectApi>(
    () => ({ status, loadError, reload, bundle: state.bundle, thinking: state.thinking, liveReply: state.liveReply, paperAnalysisProgress: state.paperAnalysisProgress, refresh, updatePaper, setDirection, completeSteps, retryClarification, cancelClarification, sendMessage, confirmProfileAndSearch, profilePaperSearch, automaticSearchError: automaticSearchNotice, retryAutomaticSearch }),
    [status, loadError, reload, state.bundle, state.thinking, state.liveReply, state.paperAnalysisProgress, refresh, updatePaper, setDirection, completeSteps, retryClarification, cancelClarification, sendMessage, confirmProfileAndSearch, profilePaperSearch, automaticSearchNotice, retryAutomaticSearch],
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useProject(): ProjectApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useProject must be used inside <ProjectProvider>')
  return v
}
