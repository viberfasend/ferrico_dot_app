import type { Folder } from './types'

export function duckduckgoFavicon(url: string): string {
  try {
    const { hostname } = new URL(url)
    return `https://icons.duckduckgo.com/ip3/${hostname}.ico`
  } catch {
    return ''
  }
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export function initials(title: string): string {
  return title.trim().charAt(0).toUpperCase() || '?'
}

export function formatDate(ts: number): string {
  const d = new Date(ts * 1000)
  const now = new Date()
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000)
  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  if (diffDays < 7) return `${diffDays}d ago`
  return d.toLocaleDateString('en', { month: 'short', day: 'numeric' })
}

export function extractErrorMessage(e: unknown): string {
  if (typeof e === 'string') return e
  if (e && typeof e === 'object' && 'message' in e)
    return String((e as { message: unknown }).message)
  return String(e)
}

/** Whether `folderId` is `ancestorId` itself or nested anywhere below it. */
export function isWithinFolder(folders: Folder[], folderId: string, ancestorId: string): boolean {
  const parents = new Map(folders.map((f) => [f.id, f.parent_id]))
  const seen = new Set<string>()
  let current: string | null | undefined = folderId
  while (current && !seen.has(current)) {
    if (current === ancestorId) return true
    seen.add(current)
    current = parents.get(current)
  }
  return false
}
