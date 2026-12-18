import { useEffect, useState, type FormEvent } from 'react'
import { GithubMark } from '@/components/apps/github'
import { Logo } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api, postJson } from '@/lib/api'
import type { Me } from '@/lib/session'

export function Login() {
  const failed = new URLSearchParams(location.search).get('signin') === 'failed'
  return (
    <div className="flex h-full items-center justify-center p-4">
      <div className="w-full max-w-[340px]">
        <Logo className="mb-5 size-8" />
        <h1 className="text-xl font-semibold tracking-tight">Sign in to GhostDock</h1>
        <p className="mt-1 mb-6 text-muted-foreground">Use your GitHub account to continue.</p>
        <Button size="lg" className="w-full" render={<a href="/api/auth/login" />} nativeButton={false}>
          <GithubMark className="size-4" /> Continue with GitHub
        </Button>
        {failed && <p className="mt-3 text-[13px] text-destructive" role="alert">GitHub sign-in did not finish. Try again.</p>}
      </div>
    </div>
  )
}

async function signOut() {
  await api('/auth/logout', { method: 'POST' })
  location.replace('/')
}

export function Activate({ me, onActivated }: { me: Me; onActivated: () => void }) {
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // Access granted directly in the database shows up without a reload
  useEffect(() => {
    const timer = setInterval(onActivated, 5000)
    return () => clearInterval(timer)
  }, [onActivated])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await postJson('/auth/activate', { key })
      onActivated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.')
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full items-center justify-center p-4">
      <form onSubmit={submit} className="w-full max-w-[380px]">
        <Logo className="mb-5 size-8" />
        <h1 className="text-xl font-semibold tracking-tight">Activate your account</h1>
        <p className="mt-1 mb-6 text-muted-foreground">Signed in as {me.login}. Enter your activation key to get access.</p>
        <div className="grid gap-2">
          <Label htmlFor="activation-key">Activation key</Label>
          <Input
            id="activation-key"
            autoFocus
            required
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-invalid={Boolean(error)}
            placeholder="TH-XXXXXX-XXXXXX-XXXXXX-XXXXXX"
            className="h-9 font-mono text-xs"
          />
          {error && <p className="text-[13px] text-destructive" role="alert">{error}</p>}
        </div>
        <Button type="submit" size="lg" className="mt-4 w-full" disabled={busy || !key.trim()}>
          {busy ? 'Activating' : 'Activate'}
        </Button>
        <Button type="button" variant="ghost" className="mt-2 w-full" onClick={signOut}>Use a different account</Button>
      </form>
    </div>
  )
}

export { signOut }
