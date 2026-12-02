import type { ResultsTab } from '@/api/client'

export const CHAT_COMMANDS = [
  { command: 'papers', tab: 'papers', label: 'Papers', hint: 'Find papers; add a topic or conditions after the command', request: 'Find papers' },
  { command: 'compare', tab: 'matrix', label: 'Compare', hint: 'Compare the included papers; add a request after the command', request: 'Compare methods' },
  { command: 'gaps', tab: 'gaps', label: 'Gaps', hint: 'Find research gaps in the analysed papers', request: 'Show research gaps' },
  { command: 'directions', tab: 'directions', label: 'Directions', hint: 'Review the saved research directions', request: 'Suggest directions' },
  { command: 'activity', tab: 'activity', label: 'Activity', hint: 'View the activity history', request: null },
  { command: 'profile', tab: 'profile', label: 'Clarify', hint: 'View or edit your idea and research profile', request: null },
] as const satisfies readonly { command: string; tab: ResultsTab; label: string; hint: string; request: string | null }[]

export function parseChatCommand(text: string) {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim())
  const command = match && CHAT_COMMANDS.find((c) => c.command === match[1].toLowerCase())
  return command ? { ...command, args: match?.[2]?.trim() ?? '' } : null
}
