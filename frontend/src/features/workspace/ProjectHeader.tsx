import { useProject } from '@/store/project'

export function ProjectHeader() {
  const { bundle } = useProject()
  if (!bundle) return null
  return <h1 className="sr-only">{bundle.project.title}</h1>
}
