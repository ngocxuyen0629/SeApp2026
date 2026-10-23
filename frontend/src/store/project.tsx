import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react'
import { askAgent, getProject, patchPaper, saveMessages, type ResultsTab } from '@/api/client'
import type { ChatMessage, Direction, Paper, ProjectBundle } from '@/types'

type Action =
  | { type: 'loading' }
  | { type: 'loaded'; bundle: ProjectBundle | null }
  | { type: 'paper'; id: string; patch: Partial<Pick<Paper, 'selection' | 'readStatus'>> }
  | { type: 'direction'; id: string; selection: Direction['selection'] }
  | { type: 'message'; message: ChatMessage }
  | { type: 'thinking'; value: boolean }

interface State {
  status: 'loading' | 'ready' | 'missing'
  bundle: ProjectBundle | null
  thinking: boolean
}

function reducer(state: State, a: Action): State {
  if (a.type === 'loading') return { status: 'loading', bundle: null, thinking: false }
  if (a.type === 'loaded') return { status: a.bundle ? 'ready' : 'missing', bundle: a.bundle, thinking: false }
  if (a.type === 'thinking') return { ...state, thinking: a.value }
  const b = state.bundle
  if (!b) return state
  switch (a.type) {
    case 'paper':
      return { ...state, bundle: { ...b, papers: b.papers.map((p) => (p.id === a.id ? { ...p, ...a.patch } : p)) } }
    case 'direction':
      return { ...state, bundle: { ...b, directions: b.directions.map((d) => (d.id === a.id ? { ...d, selection: a.selection } : d)) } }
    case 'message':
      return { ...state, bundle: { ...b, messages: [...b.messages, a.message] } }
  }
}

interface ProjectApi {
  status: State['status']
  bundle: ProjectBundle | null
  thinking: boolean
  updatePaper: (id: string, patch: Partial<Pick<Paper, 'selection' | 'readStatus'>>) => void
  setDirection: (id: string, selection: Direction['selection']) => void
  /** Adds the user's message, waits for the agent, and says which results tab the answer belongs to. */
  sendMessage: (text: string) => Promise<ResultsTab | undefined>
}

const Ctx = createContext<ProjectApi | null>(null)

export function ProjectProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, { status: 'loading', bundle: null, thinking: false })
  const bundleRef = useRef<ProjectBundle | null>(null)
  bundleRef.current = state.bundle

  useEffect(() => {
    let live = true
    dispatch({ type: 'loading' })
    getProject(projectId).then((bundle) => live && dispatch({ type: 'loaded', bundle }))
    return () => { live = false }
  }, [projectId])
  const { status } = state

  const updatePaper = useCallback<ProjectApi['updatePaper']>((id, patch) => {
    const before = bundleRef.current?.papers.find((p) => p.id === id)
    dispatch({ type: 'paper', id, patch })
    // Optimistic: roll back if the server rejects the change.
    patchPaper(projectId, id, patch).catch(() => {
      if (before) dispatch({ type: 'paper', id, patch: { selection: before.selection, readStatus: before.readStatus } })
    })
  }, [projectId])
  const setDirection = useCallback<ProjectApi['setDirection']>((id, selection) => dispatch({ type: 'direction', id, selection }), [])

  const sendMessage = useCallback<ProjectApi['sendMessage']>(async (text) => {
    const b = bundleRef.current
    if (!b) return undefined
    const user: ChatMessage = { id: `u${Date.now()}`, role: 'user', text }
    dispatch({ type: 'message', message: user })
    dispatch({ type: 'thinking', value: true })
    const reply = await askAgent(b, text)
    dispatch({ type: 'message', message: reply.message })
    dispatch({ type: 'thinking', value: false })
    saveMessages(projectId, [...b.messages, user, reply.message])
    if (reply.reload) dispatch({ type: 'loaded', bundle: await getProject(projectId) })
    return reply.tab
  }, [projectId])

  const api = useMemo<ProjectApi>(
    () => ({ status, bundle: state.bundle, thinking: state.thinking, updatePaper, setDirection, sendMessage }),
    [status, state.bundle, state.thinking, updatePaper, setDirection, sendMessage],
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useProject(): ProjectApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useProject must be used inside <ProjectProvider>')
  return v
}
