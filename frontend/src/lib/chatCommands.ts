import type { ResultsTab } from '@/api/client'

export const CHAT_COMMANDS = [
  { command: 'papers', tab: 'papers', label: 'Papers', hint: 'Tìm bài báo; thêm chủ đề hoặc điều kiện sau lệnh', request: 'Find papers' },
  { command: 'compare', tab: 'matrix', label: 'Compare', hint: 'So sánh bài đã chọn; thêm yêu cầu sau lệnh', request: 'Compare methods' },
  { command: 'gaps', tab: 'gaps', label: 'Gaps', hint: 'Phân tích khoảng trống từ các bài đã phân tích', request: 'Show research gaps' },
  { command: 'directions', tab: 'directions', label: 'Directions', hint: 'Nhận xét các hướng nghiên cứu đã lưu', request: 'Suggest directions' },
  { command: 'activity', tab: 'activity', label: 'Activity', hint: 'Xem lịch sử hoạt động', request: null },
  { command: 'profile', tab: 'profile', label: 'Understand', hint: 'Xem hoặc chỉnh ý định và hồ sơ nghiên cứu', request: null },
] as const satisfies readonly { command: string; tab: ResultsTab; label: string; hint: string; request: string | null }[]

export function parseChatCommand(text: string) {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim())
  const command = match && CHAT_COMMANDS.find((c) => c.command === match[1].toLowerCase())
  return command ? { ...command, args: match?.[2]?.trim() ?? '' } : null
}
