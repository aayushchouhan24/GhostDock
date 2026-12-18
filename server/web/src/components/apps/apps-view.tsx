import { ArrowLeft, ArrowUpRight, EllipsisVertical, GitBranch, GitCommitHorizontal, Play, Plus, RefreshCw, RotateCw, Square, Trash2, Upload } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { FilesEditor, SettingsEditor } from '@/components/apps/app-editors'
import { DeployDialog } from '@/components/apps/deploy-dialog'
import { AutoDeploy, RUNTIMES } from '@/components/apps/github'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api, displayUrl, timeAgo, type App } from '@/lib/api'
import { cn } from '@/lib/utils'

const STATUS: Record<string, { label: string; dot: string }> = {
  active: { label: 'Running', dot: 'bg-success' },
  building: { label: 'Building', dot: 'bg-warning animate-pulse' },
  activating: { label: 'Starting', dot: 'bg-warning animate-pulse' },
  failed: { label: 'Crashed', dot: 'bg-destructive' },
  inactive: { label: 'Stopped', dot: 'bg-muted-foreground' },
}

function Status({ value }: { value: string }) {
  const status = STATUS[value] ?? { label: value, dot: 'bg-muted-foreground' }
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
      <span className={cn('size-2 rounded-full', status.dot)} />
      {status.label}
    </span>
  )
}

function LogPanel({ name, kind }: { name: string; kind: string }) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLPreElement>(null)

  useEffect(() => {
    let alive = true
    const load = async () => {
      const body = await api<string>(`/apps/${name}/logs?kind=${kind}&lines=800`).catch(() => null)
      if (!alive || body === null) return
      const el = ref.current
      const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40
      setText(body)
      if (atBottom) requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight))
    }
    load()
    const timer = setInterval(load, 2000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [name, kind])

  return (
    <pre ref={ref} tabIndex={0} className="min-h-0 flex-1 overflow-auto rounded-lg border bg-neutral-950 p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-neutral-200 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {text || 'Nothing logged yet.'}
    </pre>
  )
}

function AppDetail({ app, onBack, onRedeploy, onChanged }: { app: App; onBack: () => void; onRedeploy: () => void; onChanged: () => void }) {
  const [kind, setKind] = useState(app.status === 'building' ? 'build' : 'app')
  const [confirmDelete, setConfirmDelete] = useState(false)

  const act = async (action: string) => {
    await api(`/apps/${app.name}/${action}`, { method: 'POST' }).catch((err) => toast.error(err.message))
    onChanged()
  }
  const remove = async () => {
    await api(`/apps/${app.name}`, { method: 'DELETE' }).catch((err) => toast.error(err.message))
    onBack()
  }
  const running = app.status === 'active'
  const fromGithub = app.source.type === 'github'
  const pull = async () => {
    await api(`/apps/${app.name}/pull`, { method: 'POST' }).catch((err) => toast.error(err.message))
    setKind('build')
    onChanged()
  }

  return (
    <div className="flex h-full flex-col gap-4 p-6">
      <div>
        <button onClick={onBack} className="mb-3 inline-flex items-center gap-1 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:underline">
          <ArrowLeft className="size-3.5" /> Apps
        </button>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-xl font-semibold tracking-tight">{app.name}</h1>
          <Status value={app.status} />
          <div className="ml-auto flex items-center gap-1.5">
            <Button variant="outline" render={<a href={app.url} target="_blank" rel="noreferrer" />}>Visit <ArrowUpRight /></Button>
            {fromGithub
              ? <Button onClick={pull} disabled={app.status === 'building'}><RefreshCw /> Pull latest</Button>
              : <Button onClick={onRedeploy}><Upload /> Redeploy</Button>}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label="More actions" />}><EllipsisVertical /></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                <DropdownMenuGroup>
                  <DropdownMenuItem onClick={() => act('restart')}><RotateCw /> Restart</DropdownMenuItem>
                  {running
                    ? <DropdownMenuItem onClick={() => act('stop')}><Square /> Stop</DropdownMenuItem>
                    : <DropdownMenuItem onClick={() => act('start')}><Play /> Start</DropdownMenuItem>}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setConfirmDelete(true)}><Trash2 /> Delete</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <a href={app.url} target="_blank" rel="noreferrer" className="font-mono underline-offset-2 hover:underline">{displayUrl(app.url)}</a>
          {app.runtime && <span>{RUNTIMES[app.runtime] ?? app.runtime}</span>}
          {app.source.type === 'github' && (
            <>
              <a href={`https://github.com/${app.source.repo}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
                <GitBranch className="size-3" /> {app.source.repo}{app.source.branch ? ` · ${app.source.branch}` : ''}
              </a>
              {app.source.commit && (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <GitCommitHorizontal className="size-3 shrink-0" />
                  <span className="font-mono">{app.source.commit}</span>
                  <span className="max-w-72 truncate">{app.source.message}</span>
                </span>
              )}
              <AutoDeploy app={app} onChanged={onChanged} />
            </>
          )}
        </div>
      </div>

      {app.lastDeploy && !app.lastDeploy.ok && (
        <p className="rounded-lg border border-destructive/40 px-3 py-2 text-[13px] text-destructive" role="alert">
          The last deploy failed: {app.lastDeploy.error}. {running ? 'The previous version is still running.' : 'Check the build log.'}
        </p>
      )}

      <Tabs value={kind} onValueChange={setKind} className="min-h-0 flex-1 gap-2">
        <TabsList variant="line">
          <TabsTrigger value="app">Runtime logs</TabsTrigger>
          <TabsTrigger value="build">Build logs</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
          <TabsTrigger value="files">Files</TabsTrigger>
        </TabsList>
        {kind === 'settings' && <SettingsEditor app={app} onSaved={(rebuilt) => { onChanged(); if (rebuilt) setKind('build') }} />}
        {kind === 'files' && <FilesEditor app={app} onRebuilt={() => { onChanged(); setKind('build') }} onRestarted={onChanged} />}
        {(kind === 'app' || kind === 'build') && <LogPanel name={app.name} kind={kind} />}
      </Tabs>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {app.name}?</AlertDialogTitle>
            <AlertDialogDescription>This stops the app and removes its code, logs and environment variables. It can't be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>Delete app</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

export function AppsView() {
  const [apps, setApps] = useState<App[] | null>(null)
  const [selected, setSelected] = useState<string | null>(() => location.hash.split('/')[1] ?? null)
  const [deploy, setDeploy] = useState<{ open: boolean; name?: string; file?: File | null }>({ open: false })
  const [dragging, setDragging] = useState(false)

  const refresh = useCallback(() => {
    api<App[]>('/apps').then(setApps).catch((err) => toast.error(err.message))
  }, [])

  useEffect(() => {
    if (new URLSearchParams(location.search).get('github') === 'failed') {
      toast.error('GitHub sign-in did not finish. Try again.')
      history.replaceState(null, '', location.pathname + location.hash)
    }
    refresh()
    const timer = setInterval(refresh, 2500)
    return () => clearInterval(timer)
  }, [refresh])

  const select = (name: string | null) => {
    setSelected(name)
    history.replaceState(null, '', name ? `#apps/${name}` : '#apps')
  }

  const current = apps?.find((a) => a.name === selected)
  if (current) {
    return (
      <>
        <AppDetail app={current} onBack={() => select(null)} onChanged={refresh} onRedeploy={() => setDeploy({ open: true, name: current.name })} />
        <DeployDialog open={deploy.open} presetName={deploy.name} presetFile={deploy.file} onClose={() => setDeploy({ open: false })} onDeployed={(name) => { refresh(); select(name) }} />
      </>
    )
  }

  return (
    <div
      className="h-full overflow-y-auto"
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        setDeploy({ open: true, file: e.dataTransfer.files[0] })
      }}
    >
      <div className="p-6">
        <div className="mb-5 flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight">Apps</h1>
          <Button onClick={() => setDeploy({ open: true })}><Plus /> New deployment</Button>
        </div>
        {apps === null ? (
          <div className="grid gap-2"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
        ) : apps.length === 0 ? (
          <button
            onClick={() => setDeploy({ open: true })}
            className={cn('grid w-full place-items-center gap-1 rounded-lg border border-dashed py-20 text-center outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring', dragging && 'border-ring bg-accent/40')}
          >
            <Upload className="mb-1 size-5 text-muted-foreground" />
            <span className="font-medium">Deploy your first project</span>
            <span className="text-[13px] text-muted-foreground">Import from GitHub, or drop a .zip anywhere on this page</span>
          </button>
        ) : (
          <ul className={cn('divide-y overflow-hidden rounded-lg border', dragging && 'border-ring')}>
            {apps.map((app) => (
              <li key={app.name}>
                <button onClick={() => select(app.name)} className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5 px-4 py-3 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:bg-accent/50 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_100px_90px]">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate font-medium">{app.name}</span>
                    {app.runtime && <span className="shrink-0 text-xs text-muted-foreground">{RUNTIMES[app.runtime] ?? app.runtime}</span>}
                  </span>
                  <span className="hidden truncate font-mono text-xs text-muted-foreground sm:block">{app.source.type === 'github' ? app.source.repo : displayUrl(app.url)}</span>
                  <Status value={app.status} />
                  <span className="tabular hidden text-right text-xs text-muted-foreground sm:block">{app.lastDeploy ? timeAgo(app.lastDeploy.at) : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <DeployDialog open={deploy.open} presetFile={deploy.file} onClose={() => setDeploy({ open: false })} onDeployed={(name) => { refresh(); select(name) }} />
    </div>
  )
}
