import { Ban, Check, Copy, KeyRound, ShieldCheck, UserCheck } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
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
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api, postJson, timeAgo } from '@/lib/api'
import { cn } from '@/lib/utils'

type AdminUser = {
  id: string
  login: string
  name: string
  avatar: string
  role: string
  status: 'pending' | 'active' | 'disabled'
  createdAt: number
  activatedAt?: number
  lastLogin?: number
  sessions: number
}

type ActivationKey = {
  id: string
  hint: string
  label: string
  createdAt: number
  expires: number | null
  usedByLogin?: string
  usedAt?: number
  revoked?: boolean
}

type AuditEntry = { at: number; event: string; actor: string | null; detail: string | null; ip: string | null }
type Overview = { users: AdminUser[]; keys: ActivationKey[]; audit: AuditEntry[] }

const EXPIRY = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '0', label: 'Never' },
]

const STATUS_STYLE: Record<string, string> = {
  active: 'text-success',
  pending: 'text-warning',
  disabled: 'text-destructive',
}

const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.')

function keyState(key: ActivationKey) {
  if (key.usedByLogin) return { label: `Used by ${key.usedByLogin}`, style: 'text-muted-foreground' }
  if (key.revoked) return { label: 'Revoked', style: 'text-destructive' }
  if (key.expires && key.expires < Date.now()) return { label: 'Expired', style: 'text-muted-foreground' }
  return { label: 'Unused', style: 'text-success' }
}

function NewKeysDialog({ keys, onClose }: { keys: string[]; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard?.writeText(keys.join('\n')).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <Dialog open={keys.length > 0} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Copy {keys.length > 1 ? `these ${keys.length} keys` : 'this key'} now</DialogTitle>
          <DialogDescription>Only a scrambled copy is stored, so this is the only time you can see {keys.length > 1 ? 'them' : 'it'}. Each key works once.</DialogDescription>
        </DialogHeader>
        <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed">{keys.join('\n')}</pre>
        <DialogFooter>
          <Button variant="outline" onClick={copy}>{copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}</Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function KeysPanel({ keys, onChanged }: { keys: ActivationKey[]; onChanged: () => void }) {
  const [label, setLabel] = useState('')
  const [days, setDays] = useState('7')
  const [count, setCount] = useState('1')
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<string[]>([])

  const generate = async () => {
    setBusy(true)
    try {
      const result = await postJson<{ keys: { key: string }[] }>('/admin/keys', { label, days: Number(days), count: Number(count) })
      setCreated(result.keys.map((k) => k.key))
      setLabel('')
      onChanged()
    } catch (err) {
      toast.error(message(err))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (id: string) => {
    await api(`/admin/keys/${id}`, { method: 'DELETE' }).catch((err) => toast.error(message(err)))
    onChanged()
  }

  return (
    <>
      <div className="grid gap-3 rounded-lg border p-4 sm:grid-cols-[minmax(0,1fr)_120px_72px_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="key-label">Note</Label>
          <Input id="key-label" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="Who is this for?" />
        </div>
        <div className="grid gap-1.5">
          <Label>Expires</Label>
          <Select items={EXPIRY} value={days} onValueChange={(value) => setDays(String(value))}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {EXPIRY.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="key-count">How many</Label>
          <Input id="key-count" type="number" min={1} max={20} value={count} onChange={(e) => setCount(e.target.value)} />
        </div>
        <Button onClick={generate} disabled={busy}><KeyRound /> Generate</Button>
      </div>
      <ul className="mt-4 divide-y overflow-hidden rounded-lg border">
        {keys.map((key) => {
          const state = keyState(key)
          return (
            <li key={key.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
              <code className="font-mono text-xs">••••{key.hint}</code>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{key.label || 'No note'}</span>
              <span className={state.style}>{state.label}</span>
              <span className="tabular w-16 text-right text-xs text-muted-foreground">{timeAgo(key.createdAt)}</span>
              {state.label === 'Unused' && <Button variant="ghost" size="xs" onClick={() => revoke(key.id)}>Revoke</Button>}
            </li>
          )
        })}
        {!keys.length && <li className="px-4 py-10 text-center text-[13px] text-muted-foreground">No keys yet. Generate one to invite someone.</li>}
      </ul>
      <NewKeysDialog keys={created} onClose={() => setCreated([])} />
    </>
  )
}

function UsersPanel({ users, onChanged }: { users: AdminUser[]; onChanged: () => void }) {
  const [disabling, setDisabling] = useState<AdminUser | null>(null)

  const setStatus = async (user: AdminUser, status: string) => {
    await api(`/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status }),
    }).catch((err) => toast.error(message(err)))
    onChanged()
  }

  return (
    <>
      <ul className="divide-y overflow-hidden rounded-lg border">
        {users.map((user) => (
          <li key={user.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
            <img src={user.avatar} alt="" referrerPolicy="no-referrer" className="size-7 rounded-full" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{user.login}{user.role === 'admin' && <ShieldCheck className="ml-1.5 inline size-3.5 text-muted-foreground" aria-label="Admin" />}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {user.lastLogin ? `Last sign-in ${timeAgo(user.lastLogin)}` : 'Never signed in'} · {user.sessions} session{user.sessions === 1 ? '' : 's'}
              </span>
            </span>
            <span className={cn('text-[13px] capitalize', STATUS_STYLE[user.status])}>{user.status}</span>
            {user.role !== 'admin' && (user.status === 'active'
              ? <Button variant="ghost" size="xs" onClick={() => setDisabling(user)}><Ban /> Disable</Button>
              : <Button variant="ghost" size="xs" onClick={() => setStatus(user, 'active')}><UserCheck /> Activate</Button>)}
          </li>
        ))}
        {!users.length && <li className="px-4 py-10 text-center text-[13px] text-muted-foreground">No one has signed in yet.</li>}
      </ul>
      <AlertDialog open={Boolean(disabling)} onOpenChange={(open) => !open && setDisabling(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable {disabling?.login}?</AlertDialogTitle>
            <AlertDialogDescription>They are signed out at once, their browser closes and their apps stop. You can activate them again later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => disabling && setStatus(disabling, 'disabled')}>Disable account</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function AuditPanel({ entries }: { entries: AuditEntry[] }) {
  return (
    <ul className="divide-y overflow-hidden rounded-lg border">
      {entries.map((entry, index) => (
        <li key={`${entry.at}-${index}`} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-2 text-[13px]">
          <span className="tabular w-16 shrink-0 text-xs text-muted-foreground">{timeAgo(entry.at)}</span>
          <span className="font-medium">{entry.event}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{[entry.actor, entry.detail].filter(Boolean).join(' · ')}</span>
          <code className="font-mono text-xs text-muted-foreground">{entry.ip}</code>
        </li>
      ))}
      {!entries.length && <li className="px-4 py-10 text-center text-[13px] text-muted-foreground">Nothing recorded yet.</li>}
    </ul>
  )
}

export function AdminView() {
  const [data, setData] = useState<Overview | null>(null)
  const [tab, setTab] = useState('keys')

  const refresh = useCallback(() => {
    api<Overview>('/admin/overview').then(setData).catch((err) => toast.error(message(err)))
  }, [])

  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 5000)
    return () => clearInterval(timer)
  }, [refresh])

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6">
        <h1 className="mb-4 text-xl font-semibold tracking-tight">Admin</h1>
        <Tabs value={tab} onValueChange={setTab} className="mb-4">
          <TabsList variant="line">
            <TabsTrigger value="keys">Activation keys</TabsTrigger>
            <TabsTrigger value="users">Users{data ? ` (${data.users.length})` : ''}</TabsTrigger>
            <TabsTrigger value="audit">Audit log</TabsTrigger>
          </TabsList>
        </Tabs>
        {!data ? (
          <div className="grid gap-2"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
        ) : tab === 'keys' ? (
          <KeysPanel keys={data.keys} onChanged={refresh} />
        ) : tab === 'users' ? (
          <UsersPanel users={data.users} onChanged={refresh} />
        ) : (
          <AuditPanel entries={data.audit} />
        )}
      </div>
    </div>
  )
}
