import { AppWindow, Bookmark, Code2, Globe, KeyRound, Moon, Plus, RotateCcw, ShieldCheck, Sun, UserRound, VenetianMask } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useState } from 'react'
import type { View } from '@/App'
import { Favicon, originIcon } from '@/components/browser/favicon'
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, Command } from '@/components/ui/command'
import { displayUrl } from '@/lib/api'
import { useBrowserState } from '@/lib/hooks'
import { remote } from '@/lib/remote'
import { useIsAdmin, useOpenAccount } from '@/lib/session'

export function CommandPalette({ open, onOpenChange, onView }: { open: boolean; onOpenChange: (open: boolean) => void; onView: (view: View) => void }) {
  const state = useBrowserState()
  const isAdmin = useIsAdmin()
  const openAccount = useOpenAccount()
  const { resolvedTheme, setTheme } = useTheme()
  const [query, setQuery] = useState('')

  const run = (action: () => void) => {
    action()
    setQuery('')
    onOpenChange(false)
  }
  const browse = (message: Record<string, unknown>) => run(() => {
    onView('browser')
    remote.send(message as { t: string })
  })

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Jump to a tab, open a page or run an action">
      <Command>
        <CommandInput value={query} onValueChange={setQuery} placeholder="Open a site, switch tab, run an action" />
        <CommandList>
          <CommandEmpty>No matches.</CommandEmpty>
          {query.trim() && (
            <CommandGroup heading="Open">
              <CommandItem value={`open ${query}`} onSelect={() => browse({ t: 'nav', url: query })}>
                <Globe /> Open "{query}"
              </CommandItem>
              <CommandItem value={`new tab ${query}`} onSelect={() => browse({ t: 'tab-new', url: query })}>
                <Plus /> Open "{query}" in a new tab
              </CommandItem>
            </CommandGroup>
          )}
          {Boolean(state?.tabs.length) && (
            <CommandGroup heading="Tabs">
              {state?.tabs.map((tab) => (
                <CommandItem key={tab.id} value={`tab ${tab.id} ${tab.title} ${tab.url}`} onSelect={() => browse({ t: 'tab-select', id: tab.id })}>
                  <Favicon src={tab.favicon} />
                  <span className="truncate">{tab.title || displayUrl(tab.url) || 'New tab'}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {Boolean(state?.bookmarks.length) && (
            <CommandGroup heading="Bookmarks">
              {state?.bookmarks.map((b) => (
                <CommandItem key={b.url} value={`bookmark ${b.title} ${b.url}`} onSelect={() => browse({ t: 'nav', url: b.url })}>
                  <Favicon src={originIcon(b.url)} />
                  <span className="truncate">{b.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandSeparator />
          <CommandGroup heading="Actions">
            <CommandItem onSelect={() => browse({ t: 'tab-new' })}><Plus /> New tab</CommandItem>
            <CommandItem onSelect={() => browse({ t: 'tab-new', incognito: true })}><VenetianMask /> New incognito tab</CommandItem>
            <CommandItem disabled={!state?.canReopen} onSelect={() => browse({ t: 'tab-reopen' })}><RotateCcw /> Reopen closed tab</CommandItem>
            <CommandItem onSelect={() => run(() => onView('browser'))}><Bookmark /> Go to Browser</CommandItem>
            <CommandItem onSelect={() => run(() => onView('apps'))}><AppWindow /> Go to Apps</CommandItem>
            <CommandItem onSelect={() => run(() => onView('api'))}><Code2 /> Go to API</CommandItem>
            <CommandItem onSelect={() => run(() => openAccount('profile'))}><UserRound /> Profile</CommandItem>
            <CommandItem onSelect={() => run(() => openAccount('keys'))}><KeyRound /> Create an API key</CommandItem>
            {isAdmin && <CommandItem onSelect={() => run(() => onView('admin'))}><ShieldCheck /> Go to Admin</CommandItem>}
            <CommandItem onSelect={() => run(() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'))}>
              {resolvedTheme === 'dark' ? <Sun /> : <Moon />} Switch to {resolvedTheme === 'dark' ? 'light' : 'dark'} theme
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
