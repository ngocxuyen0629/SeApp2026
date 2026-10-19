import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react'
import { getProject } from '@/api/client'
import type { ChatMessage, Direction, MatrixCell, MatrixFieldKey, Paper, ProjectBundle } from '@/types'

type Action =
  | { type: 'loading' }
  | { type: 'loaded'; bundle: ProjectBundle | null }
  | { type: 'paper'; id: string; patch: Partial<Pick<Paper, 'selection' | 'readStatus'>> }
  | { type: 'cell'; paperId: string; field: MatrixFieldKey; value: string | null }
  | { type: 'revertCell'; paperId: string; field: MatrixFieldKey }
  | { type: 'direction'; id: string; selection: Direction['selection'] }
  | { type: 'message'; message: ChatMessage }

interface State {
  status: 'loading' | 'ready' | 'missing'
  bundle: ProjectBundle | null
  /** Extracted values kept aside when the user edits a cell, so edits can be reverted. */
  originals: Record<string, MatrixCell>
}

const cellKey = (paperId: string, field: MatrixFieldKey) => `${paperId}:${field}`

function reducer(state: State, a: Action): State {
  if (a.type === 'loading') return { status: 'loading', bundle: null, originals: {} }
  if (a.type === 'loaded') return { status: a.bundle ? 'ready' : 'missing', bundle: a.bundle, originals: {} }
  const b = state.bundle
  if (!b) return state
  switch (a.type) {
    case 'paper':
      return { ...state, bundle: { ...b, papers: b.papers.map((p) => (p.id === a.id ? { ...p, ...a.patch } : p)) } }
    case 'cell': {
      const key = cellKey(a.paperId, a.field)
      let original: MatrixCell | undefined
      const analyses = b.analyses.map((an) => {
        if (an.paperId !== a.paperId) return an
        original = an.cells[a.field]
        return { ...an, cells: { ...an.cells, [a.field]: { ...original, value: a.value, origin: 'user_edited' as const } } }
      })
      const originals = original && !(key in state.originals) ? { ...state.originals, [key]: original } : state.originals
      return { ...state, bundle: { ...b, analyses }, originals }
    }
    case 'revertCell': {
      const key = cellKey(a.paperId, a.field)
      const original = state.originals[key]
      if (!original) return state
      const { [key]: _, ...originals } = state.originals
      const analyses = b.analyses.map((an) =>
        an.paperId === a.paperId ? { ...an, cells: { ...an.cells, [a.field]: original } } : an)
      return { ...state, bundle: { ...b, analyses }, originals }
    }
    case 'direction':
      return { ...state, bundle: { ...b, directions: b.directions.map((d) => (d.id === a.id ? { ...d, selection: a.selection } : d)) } }
    case 'message':
      return { ...state, bundle: { ...b, messages: [...b.messages, a.message] } }
  }
}

interface ProjectApi {
  status: State['status']
  bundle: ProjectBundle | null
  updatePaper: (id: string, patch: Partial<Pick<Paper, 'selection' | 'readStatus'>>) => void
  editCell: (paperId: string, field: MatrixFieldKey, value: string | null) => void
  revertCell: (paperId: string, field: MatrixFieldKey) => void
  setDirection: (id: string, selection: Direction['selection']) => void
  sendMessage: (text: string) => void
}

const Ctx = createContext<ProjectApi | null>(null)

export function ProjectProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, { status: 'loading', bundle: null, originals: {} })

  useEffect(() => {
    let live = true
    dispatch({ type: 'loading' })
    getProject(projectId).then((bundle) => live && dispatch({ type: 'loaded', bundle }))
    return () => { live = false }
  }, [projectId])
  const { status } = state

  const updatePaper = useCallback<ProjectApi['updatePaper']>((id, patch) => dispatch({ type: 'paper', id, patch }), [])
  const editCell = useCallback<ProjectApi['editCell']>((paperId, field, value) => dispatch({ type: 'cell', paperId, field, value }), [])
  const revertCell = useCallback<ProjectApi['revertCell']>((paperId, field) => dispatch({ type: 'revertCell', paperId, field }), [])
  const setDirection = useCallback<ProjectApi['setDirection']>((id, selection) => dispatch({ type: 'direction', id, selection }), [])
  const sendMessage = useCallback<ProjectApi['sendMessage']>(
    (text) => dispatch({ type: 'message', message: { id: `u${Date.now()}`, role: 'user', text } }), [])

  const api = useMemo<ProjectApi>(
    () => ({ status, bundle: state.bundle, updatePaper, editCell, revertCell, setDirection, sendMessage }),
    [status, state.bundle, updatePaper, editCell, revertCell, setDirection, sendMessage],
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useProject(): ProjectApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useProject must be used inside <ProjectProvider>')
  return v
}

/** For pages rendered only once the bundle is loaded (ProjectLayout guarantees this). */
export function useBundle(): ProjectBundle {
  const { bundle } = useProject()
  if (!bundle) throw new Error('Project bundle not loaded')
  return bundle
}
