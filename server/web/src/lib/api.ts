export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function api<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, options)
  const isJson = res.headers.get('content-type')?.includes('json')
  const body = isJson ? await res.json() : await res.text()
  if (!res.ok) throw new ApiError(body?.error || res.statusText, res.status)
  return body as T
}

export const postJson = <T = unknown>(path: string, body: unknown) =>
  api<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

export type App = {
  name: string
  port: number
  installCmd: string
  buildCmd: string
  startCmd: string
  env: string[]
  createdAt: string
  lastDeploy: { at: string; ok: boolean; error?: string } | null
  status: string
  url: string
  runtime: string | null
  autoDeploy: boolean
  source: { type: 'zip' } | { type: 'github'; repo: string; branch: string; rootDir: string; commit?: string; message?: string }
}

export type GithubRepo = { fullName: string; private: boolean; defaultBranch: string; pushedAt: string; language: string | null }

export type HistoryEntry = { url: string; title: string; at: number }
export type Suggestion = { url: string; title: string; bookmarked?: boolean }

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`
  return `${(bytes / 1073741824).toFixed(2)} GB`
}

export function timeAgo(value: number | string) {
  const seconds = Math.max(0, (Date.now() - new Date(value).getTime()) / 1000)
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

export function displayUrl(url: string) {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
}
