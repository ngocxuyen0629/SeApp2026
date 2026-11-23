const KEY = 'seapp.start-idea'

export function readStartIdea(): string {
  try { return sessionStorage.getItem(KEY) ?? '' } catch { return '' }
}

export function saveStartIdea(text: string): boolean {
  try {
    sessionStorage.setItem(KEY, text)
    return true
  } catch { return false }
}

export function clearStartIdea(): void {
  try { sessionStorage.removeItem(KEY) } catch { /* Storage may be unavailable. */ }
}
