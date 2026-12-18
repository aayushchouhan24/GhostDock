import { Check, Copy, KeyRound, LogOut, MonitorSmartphone, Save, UserRound } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { api, postJson, timeAgo } from '@/lib/api'
import { useMe, type AccountTab } from '@/lib/session'
import { cn } from '@/lib/utils'

type ApiKey = { id: string; name: string; hint: string; createdAt: number; expires: number | null; lastUsed: number | null }
type Device = { id: string; current: boolean; ip: string; agent: string; created: number }
type Profile = { name: string; email: string; joined: number; devices: Device[]; keys: ApiKey[] }

const EXPIRY = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: '0', label: 'Never' },
]

const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.')

function BasicInfo({ profile, onSaved }: { profile: Profile; onSaved: () => void }) {
  const me = useMe()
  const [name, setName] = useState(profile.name)
  const [email, setEmail] = useState(profile.email)
  const [busy, setBusy] = useState(false)
  const changed = name !== profile.name || email !== profile.email

  const save = async () => {
    setBusy(true)
    try {
      await api('/profile', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, email }),
      })
      toast.success('Profile saved')
      onSaved()
    } catch (err) {
      toast.error(message(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="grid gap-1.5">
        <Label htmlFor="profile-name">Display name</Label>
        <Input id="profile-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="profile-email">Email</Label>
        <Input id="profile-email" type="email" value={email} maxLength={120} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-[13px] sm:col-span-2">
        <dt className="text-muted-foreground">GitHub account</dt>
        <dd className="flex items-center gap-2">{me?.avatar && <img src={me.avatar} alt="" referrerPolicy="no-referrer" className="size-4 rounded-full" />}{me?.login}</dd>
        <dt className="text-muted-foreground">Role</dt>
        <dd className="capitalize">{me?.role}</dd>
        <dt className="text-muted-foreground">Joined</dt>
        <dd>{profile.joined ? timeAgo(profile.joined) : 'Unknown'}</dd>
      </dl>
      <div className="sm:col-span-2">
        <Button onClick={save} disabled={busy || !changed || !name.trim()}><Save /> {busy ? 'Saving' : 'Save changes'}</Button>
      </div>
    </div>
  )
}

function ApiKeys({ keys, onChanged }: { keys: ApiKey[]; onChanged: () => void }) {
  const [name, setName] = useState('')
  const [days, setDays] = useState('90')
  const [created, setCreated] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  const generate = async () => {
    setBusy(true)
    try {
      const result = await postJson<{ key: string }>('/profile/keys', { name, days: Number(days) })
      setCreated(result.key)
      setName('')
      onChanged()
    } catch (err) {
      toast.error(message(err))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (id: string) => {
    await api(`/profile/keys/${id}`, { method: 'DELETE' }).catch((err) => toast.error(message(err)))
    onChanged()
  }

  const copy = () => {
    navigator.clipboard?.writeText(created).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_130px_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="api-key-name">Key name</Label>
          <Input id="api-key-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="What will use this key?" />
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
        <Button onClick={generate} disabled={busy || !name.trim()}><KeyRound /> Create key</Button>
      </div>
      <ul className="mt-4 divide-y overflow-hidden rounded-lg border">
        {keys.map((key) => (
          <li key={key.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
            <span className="min-w-0 flex-1 truncate font-medium">{key.name}</span>
            <code className="font-mono text-xs text-muted-foreground">thk_••••{key.hint}</code>
            <span className="text-xs text-muted-foreground">{key.lastUsed ? `Used ${timeAgo(key.lastUsed)}` : 'Never used'}</span>
            <span className="text-xs text-muted-foreground">{key.expires ? (key.expires < Date.now() ? 'Expired' : `Expires ${new Date(key.expires).toLocaleDateString()}`) : 'No expiry'}</span>
            <Button variant="ghost" size="xs" onClick={() => revoke(key.id)}>Revoke</Button>
          </li>
        ))}
        {!keys.length && <li className="px-4 py-8 text-center text-[13px] text-muted-foreground">No API keys yet.</li>}
      </ul>
      <Dialog open={Boolean(created)} onOpenChange={(open) => !open && setCreated('')}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Copy your API key now</DialogTitle>
            <DialogDescription>Only a scrambled copy is stored, so this is the only time you can see it. It acts as you, so keep it private.</DialogDescription>
          </DialogHeader>
          <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs">{created}</pre>
          <DialogFooter>
            <Button variant="outline" onClick={copy}>{copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}</Button>
            <Button onClick={() => setCreated('')}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Devices({ devices, onChanged }: { devices: Device[]; onChanged: () => void }) {
  const others = devices.filter((d) => !d.current).length
  const signOutOthers = async () => {
    await postJson('/profile/sessions/end-others', {}).catch((err) => toast.error(message(err)))
    onChanged()
  }
  return (
    <>
      <ul className="divide-y overflow-hidden rounded-lg border">
        {devices.map((device) => (
          <li key={device.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
            <span className="min-w-0 flex-1 truncate" title={device.agent}>{device.agent || 'Unknown device'}</span>
            <code className="font-mono text-xs text-muted-foreground">{device.ip}</code>
            <span className="text-xs text-muted-foreground">{device.current ? 'This device' : timeAgo(device.created)}</span>
          </li>
        ))}
      </ul>
      {others > 0 && <Button variant="outline" className="mt-3" onClick={signOutOthers}><LogOut /> Sign out {others} other device{others === 1 ? '' : 's'}</Button>}
    </>
  )
}

const TABS: { id: AccountTab; label: string; description: string; icon: typeof UserRound }[] = [
  { id: 'profile', label: 'Profile', description: 'How you appear in GhostDock.', icon: UserRound },
  { id: 'keys', label: 'API keys', description: 'Use GhostDock from your own scripts. A key can do what you can.', icon: KeyRound },
  { id: 'devices', label: 'Devices', description: 'Everywhere your account is signed in right now.', icon: MonitorSmartphone },
]

export function AccountDialog({ tab, onTab, onClose, onChanged }: {
  tab: AccountTab | null
  onTab: (tab: AccountTab) => void
  onClose: () => void
  onChanged: () => void
}) {
  const me = useMe()
  const [profile, setProfile] = useState<Profile | null>(null)
  const open = Boolean(tab)
  const current = TABS.find((t) => t.id === tab) ?? TABS[0]

  const refresh = useCallback(() => {
    api<Profile>('/profile').then(setProfile).catch((err) => toast.error(message(err)))
  }, [])

  useEffect(() => {
    if (open) refresh()
  }, [open, refresh])

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[min(620px,92vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl md:flex-row">
        <aside className="flex shrink-0 flex-col gap-3 border-b bg-muted/40 p-3 md:w-56 md:border-r md:border-b-0">
          <div className="flex items-center gap-2.5 px-2 py-1.5">
            {me?.avatar && <img src={me.avatar} alt="" referrerPolicy="no-referrer" className="size-8 rounded-full" />}
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium">{me?.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{me?.login}</span>
            </span>
          </div>
          <nav className="flex gap-0.5 md:flex-col" aria-label="Account">
            {TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => onTab(id)}
                aria-current={tab === id ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent',
                  tab === id && 'bg-accent font-medium text-foreground',
                )}
              >
                <Icon className="size-4" /> {label}
              </button>
            ))}
          </nav>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <DialogHeader className="gap-1 border-b px-6 py-4">
            <DialogTitle className="text-lg tracking-tight">{current.label}</DialogTitle>
            <DialogDescription>{current.description}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            {!profile ? (
              <div className="grid gap-2"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
            ) : tab === 'keys' ? (
              <ApiKeys keys={profile.keys} onChanged={refresh} />
            ) : tab === 'devices' ? (
              <Devices devices={profile.devices} onChanged={refresh} />
            ) : (
              <BasicInfo profile={profile} onSaved={() => { refresh(); onChanged() }} />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
