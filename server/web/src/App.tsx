import { useCallback, useEffect, useState } from 'react'
import { AdminView } from '@/components/admin/admin-view'
import { ApiView } from '@/components/api/api-view'
import { AppsView } from '@/components/apps/apps-view'
import { BrowserView } from '@/components/browser/browser-view'
import { CommandPalette } from '@/components/command-palette'
import { Activate, Login } from '@/components/login'
import { AccountDialog } from '@/components/profile/profile-view'
import { Topbar } from '@/components/topbar'
import { api } from '@/lib/api'
import { remote } from '@/lib/remote'
import { AccountContext, MeContext, type AccountTab, type Me } from '@/lib/session'

export type View = 'browser' | 'apps' | 'api' | 'admin'
const VIEWS: View[] = ['browser', 'apps', 'api', 'admin']
const ADMIN_VIEWS: View[] = ['admin']

function viewFromHash(): View {
  const hash = location.hash.slice(1).split('/')[0] as View
  return VIEWS.includes(hash) ? hash : 'browser'
}

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [view, setViewState] = useState<View>(viewFromHash)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [account, setAccount] = useState<AccountTab | null>(null)

  const check = useCallback(() => {
    api<{ user: Me | null }>('/auth/me').then(
      ({ user }) => {
        setMe(user)
        if (user?.status === 'active') remote.start()
      },
      () => setMe(null),
    )
  }, [])

  useEffect(check, [check])

  useEffect(() => {
    const onHash = () => setViewState(viewFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopPropagation()
        setPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const setView = (next: View) => {
    location.hash = next
  }

  if (me === undefined) return null
  if (!me) return <Login />
  if (me.status !== 'active') return <Activate me={me} onActivated={check} />

  const shown = me.role !== 'admin' && ADMIN_VIEWS.includes(view) ? 'browser' : view

  return (
    <MeContext.Provider value={me}>
      <AccountContext.Provider value={setAccount}>
      <div className="flex h-full flex-col">
        <Topbar view={shown} onView={setView} onPalette={() => setPaletteOpen(true)} />
        <main className="min-h-0 flex-1">
          <div className="h-full" hidden={shown !== 'browser'}>
            <BrowserView visible={shown === 'browser'} />
          </div>
          {shown === 'apps' && <AppsView />}
          {shown === 'api' && <ApiView />}
          {shown === 'admin' && <AdminView />}
        </main>
        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} onView={setView} />
        <AccountDialog tab={account} onTab={setAccount} onClose={() => setAccount(null)} onChanged={check} />
      </div>
      </AccountContext.Provider>
    </MeContext.Provider>
  )
}
