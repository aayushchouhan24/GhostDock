import { Check, Copy, Zap } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api, type App } from '@/lib/api'

export const RUNTIMES: Record<string, string> = {
  node: 'Node.js',
  python: 'Python',
  go: 'Go',
  rust: 'Rust',
  java: 'Java',
  docker: 'Docker',
}

const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.')

export function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.77-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
    </svg>
  )
}

export function AutoDeploy({ app, onChanged }: { app: App; onChanged: () => void }) {
  const [manual, setManual] = useState<{ url: string; secret: string } | null>(null)
  const [copied, setCopied] = useState('')

  const enable = async () => {
    try {
      const result = await api<{ created: boolean; url: string; secret: string }>(`/apps/${app.name}/autodeploy`, { method: 'POST' })
      if (result.created) toast.success('Pushes to this branch will now deploy automatically.')
      else setManual(result)
      onChanged()
    } catch (err) {
      toast.error(message(err))
    }
  }

  const disable = async () => {
    await api(`/apps/${app.name}/autodeploy`, { method: 'DELETE' }).catch((err) => toast.error(message(err)))
    onChanged()
  }

  const copy = (value: string, key: string) => {
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(key)
      setTimeout(() => setCopied(''), 1500)
    })
  }

  const row = (label: string, value: string, key: string) => (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      <div className="flex gap-1.5">
        <Input readOnly value={value} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button variant="outline" size="icon" aria-label={`Copy ${label}`} onClick={() => copy(value, key)}>{copied === key ? <Check /> : <Copy />}</Button>
      </div>
    </div>
  )

  return (
    <>
      {app.autoDeploy ? (
        <button onClick={disable} title="Turn off deploy on push" className="outline-none focus-visible:underline">
          <Badge variant="outline" className="gap-1 text-success"><Zap className="size-3" /> Deploys on push</Badge>
        </button>
      ) : (
        <button onClick={enable} className="inline-flex items-center gap-1 underline underline-offset-2 outline-none hover:text-foreground focus-visible:text-foreground">
          <Zap className="size-3" /> Deploy on push
        </button>
      )}
      <Dialog open={Boolean(manual)} onOpenChange={(open) => !open && setManual(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add this webhook on GitHub</DialogTitle>
            <DialogDescription>
              GhostDock doesn't have access to this repo. In the repo, open Settings, then Webhooks, then Add webhook. Set the content type to application/json and paste these in.
            </DialogDescription>
          </DialogHeader>
          {manual && (
            <div className="grid gap-3">
              {row('Payload URL', manual.url, 'url')}
              {row('Secret', manual.secret, 'secret')}
            </div>
          )}
          <DialogFooter><Button onClick={() => setManual(null)}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
