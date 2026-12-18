import { KeyRound, LogOut, MonitorSmartphone, Monitor, Moon, Search, Sun, UserRound } from 'lucide-react'
import { useTheme } from 'next-themes'
import type { View } from '@/App'
import { signOut } from '@/components/login'
import { Logo } from '@/components/logo'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Kbd } from '@/components/ui/kbd'
import { useConnection } from '@/lib/hooks'
import { useMe, useOpenAccount } from '@/lib/session'
import { cn } from '@/lib/utils'

const NAV: { id: View; label: string; admin?: boolean }[] = [
  { id: 'browser', label: 'Browser' },
  { id: 'apps', label: 'Apps' },
  { id: 'api', label: 'API' },
  { id: 'admin', label: 'Admin', admin: true },
]

const CONNECTION = {
  connecting: { label: 'Connecting', dot: 'bg-warning' },
  live: { label: 'Live', dot: 'bg-success' },
  lost: { label: 'Reconnecting', dot: 'bg-destructive' },
}

export function Topbar({ view, onView, onPalette }: { view: View; onView: (v: View) => void; onPalette: () => void }) {
  const connection = CONNECTION[useConnection()]
  const { theme, setTheme } = useTheme()
  const me = useMe()
  const openAccount = useOpenAccount()
  const items = NAV.filter((item) => !item.admin || me?.role === 'admin')

  return (
    <header className="flex h-12 shrink-0 items-stretch gap-1 border-b bg-background pr-2 pl-3">
      <div className="mr-3 flex items-center gap-2">
        <Logo className="size-5" />
        <span className="hidden font-medium tracking-tight sm:inline">GhostDock</span>
      </div>
      <nav className="flex items-stretch gap-0.5" aria-label="Sections">
        {items.map((item) => (
          <button
            key={item.id}
            onClick={() => onView(item.id)}
            aria-current={view === item.id ? 'page' : undefined}
            className={cn(
              'relative px-2.5 text-[13px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground',
              view === item.id && 'font-medium text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-foreground',
            )}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-1.5">
        <span className="hidden items-center gap-1.5 pr-1 text-xs text-muted-foreground sm:flex" role="status">
          <span className={cn('size-1.5 rounded-full', connection.dot)} />
          {connection.label}
        </span>
        <Button variant="outline" size="sm" onClick={onPalette} className="hidden w-44 justify-start gap-2 pr-1 text-muted-foreground md:flex">
          <Search />
          <span className="font-normal">Search</span>
          <Kbd className="ml-auto">Ctrl K</Kbd>
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={onPalette} aria-label="Search" className="md:hidden">
          <Search />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Account" className="overflow-hidden rounded-full" />}>
            {me?.avatar ? <img src={me.avatar} alt="" referrerPolicy="no-referrer" className="size-6 rounded-full" /> : <UserRound />}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="truncate">{me?.name || me?.login}</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => openAccount('profile')}><UserRound /> Profile</DropdownMenuItem>
              <DropdownMenuItem onClick={() => openAccount('keys')}><KeyRound /> API keys</DropdownMenuItem>
              <DropdownMenuItem onClick={() => openAccount('devices')}><MonitorSmartphone /> Devices</DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
                <DropdownMenuRadioItem value="light"><Sun /> Light</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark"><Moon /> Dark</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="system"><Monitor /> System</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={signOut}><LogOut /> Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}
