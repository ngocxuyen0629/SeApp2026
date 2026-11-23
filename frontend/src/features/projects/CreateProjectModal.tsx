import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2, Sparkles, X } from 'lucide-react'
import { createProject } from '@/api/client'
import { ApiError } from '@/api/http'
import { Button, IconButton } from '@/components/ui'
import type { ProjectSummary } from '@/types'

interface CreateProjectModalProps {
  isOpen: boolean
  onClose: () => void
  onCreated?: (project: ProjectSummary) => void
}

export function CreateProjectModal({ isOpen, onClose, onCreated }: CreateProjectModalProps) {
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [originalIdea, setOriginalIdea] = useState('')
  const [domain, setDomain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  if (!isOpen) return null

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!title.trim()) {
      setError('Please provide a research title.')
      return
    }
    if (!originalIdea.trim()) {
      setError('Please describe your initial research idea.')
      return
    }

    try {
      setLoading(true)
      setError(null)
      const project = await createProject({
        title: title.trim(),
        originalIdea: originalIdea.trim(),
        domain: domain.trim() || undefined,
      }, true)
      onCreated?.(project)
      onClose()
      navigate(`/projects/${project.id}`, { state: { startClarification: true } })
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message)
      } else {
        setError('Failed to create project. Please try again.')
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-xs anim-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="relative w-full max-w-xl rounded-xl border border-line bg-surface p-6 shadow-pop sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="eyebrow text-brand">New workspace</p>
            <h2 id="modal-title" className="mt-1 font-display text-2xl tracking-tight text-ink">
              Start a new research project
            </h2>
            <p className="mt-1 text-sm text-ink-soft">
              Every project begins with a rough question or hunch that evolves into evidence-backed directions.
            </p>
          </div>
          <IconButton label="Close" icon={X} onClick={onClose} className="-mr-2 -mt-2" />
        </div>

        {error && (
          <div role="alert" className="mt-4 rounded-md border border-bad/30 bg-bad-bg p-3 text-sm text-bad">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="project-title" className="block text-xs font-semibold tracking-wide uppercase text-ink">
              Research Title / Topic <span className="text-bad">*</span>
            </label>
            <input
              id="project-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. AI-driven Research Discovery & Gap Verification"
              className="mt-1.5 w-full rounded-md border border-line-strong bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
            />
          </div>

          <div>
            <label htmlFor="project-domain" className="block text-xs font-semibold tracking-wide uppercase text-ink">
              Domain / Academic Discipline
            </label>
            <input
              id="project-domain"
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="e.g. Computer Science, Healthcare AI, Software Engineering"
              className="mt-1.5 w-full rounded-md border border-line-strong bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
            />
          </div>

          <div>
            <label htmlFor="project-idea" className="block text-xs font-semibold tracking-wide uppercase text-ink">
              Initial Idea / Problem Statement <span className="text-bad">*</span>
            </label>
            <textarea
              id="project-idea"
              required
              rows={4}
              value={originalIdea}
              onChange={(e) => setOriginalIdea(e.target.value)}
              placeholder="Describe your research idea, what problems you want to investigate, or your initial thoughts..."
              className="mt-1.5 w-full rounded-md border border-line-strong bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
            />
            <p className="mt-1 text-xs text-ink-faint">
              You will refine this with the AI Problem Clarifier in Stage 1.
            </p>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
            <Button variant="ghost" onClick={onClose} disabled={loading}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={loading}
              icon={loading ? Loader2 : Sparkles}
            >
              {loading ? 'Creating project...' : 'Create project'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
