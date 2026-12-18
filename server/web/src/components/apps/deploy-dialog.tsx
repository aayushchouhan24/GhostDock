import { Check, ChevronDown, FileArchive, Lock, Search, Upload } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { GithubMark } from '@/components/apps/github'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { api, formatBytes, postJson, timeAgo, type App, type GithubRepo } from '@/lib/api'
import { useIsAdmin } from '@/lib/session'
import { cn } from '@/lib/utils'

type Status = {
  oauthConfigured: boolean
  oauthLogin: string | null
  configured: boolean
  installUrl?: string
  installations: { id: number; account: string; selection: string }[]
}

type Settings = { rootDir: string; installCmd: string; buildCmd: string; startCmd: string; port: string; env: string }

const EMPTY: Settings = { rootDir: '', installCmd: '', buildCmd: '', startCmd: '', port: '', env: '' }
const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.')

function slug(value: string) {
  return value.split('/').pop()!.replace(/\.(git|zip)$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
}

function Body({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:overflow-hidden">
      <div className="flex min-h-0 flex-col gap-4 p-6 md:overflow-y-auto">{left}</div>
      <div className="grid content-start gap-4 border-t bg-muted/30 p-6 md:overflow-y-auto md:border-t-0 md:border-l">{right}</div>
    </div>
  )
}

function Footer({ error, busy, ready, onCancel, onDeploy, busyLabel }: {
  error: string
  busy: boolean
  ready: boolean
  onCancel: () => void
  onDeploy: () => void
  busyLabel: string
}) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-t px-6 py-3.5">
      {error
        ? <p className="min-w-0 flex-1 text-[13px] text-destructive" role="alert">{error}</p>
        : <p className="min-w-0 flex-1 text-xs text-muted-foreground">Your app gets its port in <code className="font-mono">$PORT</code> and must listen on it.</p>}
      <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      <Button onClick={onDeploy} disabled={busy || !ready} className="min-w-24">{busy ? busyLabel : 'Deploy'}</Button>
    </div>
  )
}

function SettingsFields({ name, onName, nameLocked, branch, onBranch, form, onForm, git }: {
  name: string
  onName: (value: string) => void
  nameLocked?: boolean
  branch?: string
  onBranch?: (value: string) => void
  form: Settings
  onForm: (form: Settings) => void
  git: boolean
}) {
  const [advanced, setAdvanced] = useState(false)
  const field = (key: keyof Settings, label: string, placeholder: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`deploy-${key}`}>{label}</Label>
      <Input id={`deploy-${key}`} value={form[key]} onChange={(e) => onForm({ ...form, [key]: e.target.value })} placeholder={placeholder} spellCheck={false} className="font-mono text-xs" />
    </div>
  )
  return (
    <>
      <div className={cn('grid gap-3', git && 'grid-cols-2')}>
        <div className="grid gap-1.5">
          <Label htmlFor="deploy-name">App name</Label>
          <Input id="deploy-name" value={name} readOnly={nameLocked} onChange={(e) => onName(e.target.value)} placeholder="my-app" spellCheck={false} />
        </div>
        {git && (
          <div className="grid gap-1.5">
            <Label htmlFor="deploy-branch">Branch</Label>
            <Input id="deploy-branch" value={branch} onChange={(e) => onBranch?.(e.target.value)} placeholder="Default branch" spellCheck={false} />
          </div>
        )}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="deploy-env">Environment variables</Label>
        <Textarea id="deploy-env" rows={4} value={form.env} onChange={(e) => onForm({ ...form, env: e.target.value })} placeholder={'DATABASE_URL=...\nAPI_KEY=...'} spellCheck={false} className="font-mono text-xs" />
      </div>
      <button
        type="button"
        onClick={() => setAdvanced(!advanced)}
        aria-expanded={advanced}
        className="flex items-center justify-between rounded-md border bg-background px-3 py-2 text-[13px] outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        Build settings
        <ChevronDown className={cn('size-4 text-muted-foreground transition-transform', advanced && 'rotate-180')} />
      </button>
      {advanced && (
        <div className="grid gap-3">
          {git && field('rootDir', 'Root directory', 'For a project inside a monorepo')}
          {field('installCmd', 'Install command', 'Detected')}
          {field('buildCmd', 'Build command', 'Detected')}
          {field('startCmd', 'Start command', 'Detected')}
          {field('port', 'Port', 'Auto')}
        </div>
      )}
    </>
  )
}

function ConnectCard({ status, isAdmin }: { status: Status; isAdmin: boolean }) {
  const href = status.configured ? status.installUrl! : status.oauthConfigured ? '/api/github/login' : isAdmin ? '/api/github/connect' : null
  return (
    <div className="grid flex-1 place-items-center rounded-lg border border-dashed p-6 text-center">
      <div className="grid justify-items-center gap-2">
        <span className="grid size-11 place-items-center rounded-full bg-muted"><GithubMark className="size-5" /></span>
        <p className="font-medium">{status.configured ? 'Choose your repositories' : 'Connect GitHub'}</p>
        <p className="max-w-64 text-[13px] text-muted-foreground">See your repositories here and deploy in one click, private ones included.</p>
        {href && (
          <Button className="mt-1" render={<a href={href} />} nativeButton={false}>
            <GithubMark className="size-3.5" /> {status.configured ? 'Install on GitHub' : 'Continue with GitHub'}
          </Button>
        )}
      </div>
    </div>
  )
}

function GithubDeploy({ onDeployed, onCancel }: { onDeployed: (name: string) => void; onCancel: () => void }) {
  const isAdmin = useIsAdmin()
  const [status, setStatus] = useState<Status | null>(null)
  const [repos, setRepos] = useState<GithubRepo[] | null>(null)
  const [reposError, setReposError] = useState('')
  const [filter, setFilter] = useState('')
  const [repo, setRepo] = useState('')
  const [name, setName] = useState('')
  const [branch, setBranch] = useState('')
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    const next = await api<Status>('/github').catch(() => null)
    if (!next) return
    setStatus(next)
    if (!next.installations.length && !next.oauthLogin) return
    try {
      setRepos(await api<GithubRepo[]>('/github/repos'))
      setReposError('')
    } catch (err) {
      setReposError(message(err))
      setStatus(await api<Status>('/github').catch(() => next))
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const visible = useMemo(() => {
    const q = filter.toLowerCase()
    return (repos ?? []).filter((r) => r.fullName.toLowerCase().includes(q)).slice(0, 50)
  }, [repos, filter])

  const pick = (fullName: string, defaultBranch = '') => {
    setRepo(fullName)
    setBranch(defaultBranch)
    setName(slug(fullName))
    setError('')
  }

  const deploy = async () => {
    setBusy(true)
    setError('')
    try {
      const app = await postJson<App>('/apps/github', { name, repo, branch, ...form })
      onDeployed(app.name)
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  const connected = status && (status.installations.length > 0 || status.oauthLogin)

  const left = (
    <>
      {status === null ? (
        <div className="grid gap-2"><Skeleton className="h-9" /><Skeleton className="h-52" /></div>
      ) : connected ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
              <GithubMark className="size-4 shrink-0" />
              <span className="truncate">{status.oauthLogin ?? status.installations.map((i) => i.account).join(', ')}</span>
            </p>
            {status.installUrl && <a href={status.installUrl} className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">Adjust access</a>}
          </div>
          <div className="relative">
            <Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search repositories" aria-label="Search repositories" className="pl-8" />
          </div>
          <ul className="min-h-48 flex-1 divide-y overflow-y-auto rounded-lg border">
            {visible.map((r) => (
              <li key={r.fullName}>
                <button
                  type="button"
                  onClick={() => pick(r.fullName, r.defaultBranch)}
                  aria-pressed={repo === r.fullName}
                  className={cn('flex w-full items-center gap-3 px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent', repo === r.fullName && 'bg-accent')}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium">{r.fullName.split('/')[1]}</span>
                      {r.private && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private" />}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{[r.fullName.split('/')[0], r.language, timeAgo(r.pushedAt)].filter(Boolean).join(' · ')}</span>
                  </span>
                  {repo === r.fullName && <Check className="size-4 shrink-0" />}
                </button>
              </li>
            ))}
            {repos === null && !reposError && <li className="p-6 text-center text-[13px] text-muted-foreground">Loading your repositories</li>}
            {reposError && <li className="p-6 text-center text-[13px] text-destructive" role="alert">{reposError}</li>}
            {repos !== null && !visible.length && <li className="p-6 text-center text-[13px] text-muted-foreground">{filter ? 'No repositories match that search.' : 'This account has no repositories yet.'}</li>}
          </ul>
        </>
      ) : (
        <ConnectCard status={status} isAdmin={isAdmin} />
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="deploy-repo">{connected ? 'Or paste a repository' : 'Or paste a public repository'}</Label>
        <Input
          id="deploy-repo"
          value={repo}
          onChange={(e) => {
            setRepo(e.target.value)
            setName(slug(e.target.value))
          }}
          placeholder="owner/name or a GitHub URL"
          spellCheck={false}
          className="font-mono text-xs"
        />
      </div>
      {isAdmin && status?.oauthConfigured && !status.configured && (
        <a href="/api/github/connect" className="w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
          Limit access to selected repositories with a GitHub App
        </a>
      )}
    </>
  )

  return (
    <>
      <Body left={left} right={<SettingsFields git name={name} onName={setName} branch={branch} onBranch={setBranch} form={form} onForm={setForm} />} />
      <Footer error={error} busy={busy} busyLabel="Starting" ready={Boolean(repo.trim() && name.trim())} onCancel={onCancel} onDeploy={deploy} />
    </>
  )
}

function ZipDeploy({ presetName, presetFile, onDeployed, onCancel }: {
  presetName?: string
  presetFile?: File | null
  onDeployed: (name: string) => void
  onCancel: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState(presetName ?? '')
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const choose = useCallback((next: File | undefined | null) => {
    if (!next) return
    if (!/\.zip$/i.test(next.name)) {
      setError('That is not a .zip file.')
      return
    }
    setError('')
    setFile(next)
    setName((current) => current || slug(next.name))
  }, [])

  useEffect(() => choose(presetFile), [presetFile, choose])

  const deploy = async () => {
    const body = new FormData()
    body.set('name', name.trim())
    for (const [key, value] of Object.entries(form)) if (key !== 'rootDir') body.set(key, value)
    body.set('zip', file!)
    setBusy(true)
    setError('')
    try {
      const app = await api<App>('/apps', { method: 'POST', body })
      onDeployed(app.name)
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  const left = (
    <>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          choose(e.dataTransfer.files[0])
        }}
        className={cn('grid min-h-56 flex-1 place-items-center rounded-lg border border-dashed p-6 text-center outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring', over && 'border-ring bg-accent/40')}
      >
        <span className="grid justify-items-center gap-2">
          <span className="grid size-11 place-items-center rounded-full bg-muted">
            {file ? <FileArchive className="size-5" /> : <Upload className="size-5" />}
          </span>
          <span className="font-medium break-all">{file ? file.name : 'Drop your .zip here'}</span>
          <span className="tabular text-[13px] text-muted-foreground">{file ? `${formatBytes(file.size)} · click to change` : 'or click to browse, up to 500 MB'}</span>
        </span>
      </button>
      <input ref={inputRef} type="file" accept=".zip,application/zip" hidden onChange={(e) => choose(e.target.files?.[0])} />
    </>
  )

  return (
    <>
      <Body left={left} right={<SettingsFields git={false} name={name} onName={setName} nameLocked={Boolean(presetName)} form={form} onForm={setForm} />} />
      <Footer error={error} busy={busy} busyLabel="Uploading" ready={Boolean(file && name.trim())} onCancel={onCancel} onDeploy={deploy} />
    </>
  )
}

export function DeployDialog({ open, onClose, presetName, presetFile, onDeployed }: {
  open: boolean
  onClose: () => void
  presetName?: string
  presetFile?: File | null
  onDeployed: (name: string) => void
}) {
  const [source, setSource] = useState('github')
  const zipOnly = Boolean(presetName)

  useEffect(() => {
    if (open) setSource(presetName || presetFile ? 'zip' : 'github')
  }, [open, presetName, presetFile])

  const done = (name: string) => {
    onDeployed(name)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[min(680px,92vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <DialogHeader className="gap-1 px-6 pt-5 pb-3">
          <DialogTitle className="text-lg tracking-tight">{presetName ? `Redeploy ${presetName}` : 'New deployment'}</DialogTitle>
          <DialogDescription>Docker, Node, Python, Go, Rust, Java and static sites are detected, built and started for you.</DialogDescription>
        </DialogHeader>
        {!zipOnly && (
          <div className="border-b px-6">
            <Tabs value={source} onValueChange={setSource}>
              <TabsList variant="line">
                <TabsTrigger value="github"><GithubMark className="size-3.5" /> GitHub</TabsTrigger>
                <TabsTrigger value="zip"><Upload /> Upload zip</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        )}
        {source === 'github' && !zipOnly
          ? <GithubDeploy onDeployed={done} onCancel={onClose} />
          : <ZipDeploy presetName={presetName} presetFile={presetFile} onDeployed={done} onCancel={onClose} />}
      </DialogContent>
    </Dialog>
  )
}
