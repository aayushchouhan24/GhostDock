import { FileCode2, Hammer, RotateCw, Save } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { api, type App } from '@/lib/api'
import { cn } from '@/lib/utils'

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.')

export function SettingsEditor({ app, onSaved }: { app: App; onSaved: (rebuilt: boolean) => void }) {
  const [form, setForm] = useState({
    installCmd: app.installCmd,
    buildCmd: app.buildCmd,
    startCmd: app.startCmd,
    port: String(app.port),
    env: '',
  })
  const [envLoaded, setEnvLoaded] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api<string>(`/apps/${app.name}/env`).then((env) => {
      setForm((f) => ({ ...f, env }))
      setEnvLoaded(true)
    }).catch((err) => toast.error(errorText(err)))
  }, [app.name])

  const rebuilds = form.installCmd !== app.installCmd || form.buildCmd !== app.buildCmd

  const save = async () => {
    setBusy(true)
    try {
      await api(`/apps/${app.name}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(form),
      })
      toast.success(rebuilds ? 'Saved. Rebuilding now.' : 'Saved and restarted.')
      onSaved(rebuilds)
    } catch (err) {
      toast.error(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const field = (key: 'installCmd' | 'buildCmd' | 'startCmd', label: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`edit-${key}`}>{label}</Label>
      <Input id={`edit-${key}`} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} spellCheck={false} className="font-mono text-xs" />
    </div>
  )

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid gap-4 pb-6 pt-1 lg:grid-cols-2">
        {field('installCmd', 'Install command')}
        {field('buildCmd', 'Build command')}
        {field('startCmd', 'Start command')}
        <div className="grid w-28 gap-1.5">
          <Label htmlFor="edit-port">Port</Label>
          <Input id="edit-port" type="number" min={1024} max={65535} value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="edit-env">Environment variables</Label>
          {envLoaded ? (
            <Textarea id="edit-env" rows={7} value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} placeholder={'DATABASE_URL=...\nAPI_KEY=...'} spellCheck={false} className="font-mono text-xs" />
          ) : (
            <Skeleton className="h-32" />
          )}
          <p className="text-xs text-muted-foreground">One KEY=value per line. PORT, HOST and NODE_ENV are set for you.</p>
        </div>
        <div className="flex items-center gap-3">
          <Button onClick={save} disabled={busy || !envLoaded}>
            <Save /> {busy ? 'Saving' : rebuilds ? 'Save and rebuild' : 'Save and restart'}
          </Button>
        </div>
      </div>
    </div>
  )
}

export function FilesEditor({ app, onRebuilt, onRestarted }: { app: App; onRebuilt: () => void; onRestarted: () => void }) {
  const [files, setFiles] = useState<string[] | null>(null)
  const [path, setPath] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [original, setOriginal] = useState('')
  const [problem, setProblem] = useState('')
  const [filter, setFilter] = useState('')
  const [saving, setSaving] = useState(false)
  const dirty = content !== original

  useEffect(() => {
    api<string[]>(`/apps/${app.name}/files`).then(setFiles).catch((err) => toast.error(errorText(err)))
  }, [app.name])

  const open = async (next: string) => {
    if (dirty && !confirm(`Discard your unsaved changes to ${path}?`)) return
    setPath(next)
    setProblem('')
    try {
      const text = await api<string>(`/apps/${app.name}/files?path=${encodeURIComponent(next)}`)
      setContent(text)
      setOriginal(text)
    } catch (err) {
      setContent('')
      setOriginal('')
      setProblem(errorText(err))
    }
  }

  const save = async () => {
    if (!path || !dirty) return
    setSaving(true)
    try {
      await api(`/apps/${app.name}/files`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path, content }),
      })
      setOriginal(content)
      toast.success(`Saved ${path}. Restart or rebuild to apply it.`)
    } catch (err) {
      toast.error(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  const restart = () => api(`/apps/${app.name}/restart`, { method: 'POST' }).then(() => {
    toast.success('Restarted')
    onRestarted()
  }, (err) => toast.error(errorText(err)))

  const rebuild = () => api(`/apps/${app.name}/rebuild`, { method: 'POST' }).then(onRebuilt, (err) => toast.error(errorText(err)))

  const visible = useMemo(() => {
    const q = filter.toLowerCase()
    return (files ?? []).filter((f) => f.toLowerCase().includes(q))
  }, [files, filter])

  return (
    <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-[240px_minmax(0,1fr)]">
      <div className="flex min-h-0 max-h-48 flex-col gap-2 md:max-h-none">
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter files" aria-label="Filter files" />
        <ul className="min-h-0 flex-1 overflow-y-auto rounded-lg border p-1">
          {files === null && <li className="p-2 text-[13px] text-muted-foreground">Loading files</li>}
          {files !== null && !visible.length && <li className="p-2 text-[13px] text-muted-foreground">No files found.</li>}
          {visible.map((file) => (
            <li key={file}>
              <button
                onClick={() => open(file)}
                title={file}
                className={cn('w-full truncate rounded px-2 py-1 text-left font-mono text-xs outline-none hover:bg-accent focus-visible:bg-accent', path === file && 'bg-accent')}
              >
                {file}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex min-h-0 flex-col gap-2">
        <div className="flex min-h-8 flex-wrap items-center gap-2">
          <span className="mr-auto truncate font-mono text-xs text-muted-foreground">
            {path ? `${path}${dirty ? ' (unsaved)' : ''}` : 'Pick a file to edit'}
          </span>
          <Button size="sm" onClick={save} disabled={!dirty || saving}><Save /> {saving ? 'Saving' : 'Save'}</Button>
          <Button size="sm" variant="outline" onClick={restart}><RotateCw /> Restart</Button>
          <Button size="sm" variant="outline" onClick={rebuild}><Hammer /> Rebuild</Button>
        </div>
        {path && !problem ? (
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                save()
              }
            }}
            spellCheck={false}
            aria-label={`Contents of ${path}`}
            className="min-h-64 flex-1 resize-none rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-relaxed outline-none focus-visible:border-ring"
          />
        ) : (
          <div className="grid min-h-64 flex-1 place-items-center rounded-lg border border-dashed p-6 text-center text-[13px] text-muted-foreground">
            <span className="grid justify-items-center gap-2">
              <FileCode2 className="size-5" />
              {problem || 'Changes are saved straight to the deployed code. node_modules and build output are hidden.'}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
