import { Globe, Loader2, Lock, Search, Star, VenetianMask } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Favicon, originIcon } from '@/components/browser/favicon'
import { api, displayUrl, type Suggestion } from '@/lib/api'
import { useActiveTab, useBrowserState } from '@/lib/hooks'
import { remote } from '@/lib/remote'
import { cn } from '@/lib/utils'

const ENGINE_NAMES: Record<string, string> = { duckduckgo: 'DuckDuckGo', bing: 'Bing', google: 'Google' }

export function Omnibox({ inputRef, onLeave }: { inputRef: React.RefObject<HTMLInputElement | null>; onLeave: () => void }) {
  const tab = useActiveTab()
  const state = useBrowserState()
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(false)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [selected, setSelected] = useState(-1)
  const requestId = useRef(0)

  const url = tab?.url === 'about:blank' ? '' : (tab?.url ?? '')
  const shown = editing ? value : url
  const bookmarked = state?.bookmarks.some((b) => b.url === tab?.url)
  const secure = url.startsWith('https:')
  const engine = ENGINE_NAMES[state?.settings.searchEngine ?? ''] ?? 'the web'
  const open = editing && value.trim().length > 0

  useEffect(() => {
    const q = value.trim()
    if (!editing || !q) return
    const id = ++requestId.current
    const timer = setTimeout(() => {
      api<Suggestion[]>(`/browser/suggest?q=${encodeURIComponent(q)}`).then((list) => {
        if (id === requestId.current) setSuggestions(list)
      }).catch(() => {})
    }, 70)
    return () => clearTimeout(timer)
  }, [value, editing])

  const go = (target: string) => {
    if (!target.trim()) return
    setEditing(false)
    setSuggestions([])
    setSelected(-1)
    remote.send({ t: 'nav', url: target })
    inputRef.current?.blur()
    onLeave()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const count = suggestions.length
    if (e.key === 'ArrowDown' && count) {
      e.preventDefault()
      setSelected((s) => (s + 1) % count)
    } else if (e.key === 'ArrowUp' && count) {
      e.preventDefault()
      setSelected((s) => (s <= 0 ? count - 1 : s - 1))
    } else if (e.key === 'Escape') {
      setEditing(false)
      inputRef.current?.blur()
      onLeave()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      go(selected >= 0 ? suggestions[selected].url : value)
    }
  }

  const leading = tab?.loading ? <Loader2 className="animate-spin" />
    : tab?.incognito ? <VenetianMask className="text-incognito" />
    : secure ? <Lock />
    : url ? <Globe />
    : <Search />

  return (
    <div className="relative min-w-0 flex-1">
      <div className={cn(
        'flex h-8 items-center gap-2 rounded-md border bg-muted/50 pr-1 pl-2.5 transition-colors focus-within:border-ring focus-within:bg-background',
        tab?.incognito && 'border-incognito/40',
      )}>
        <span className="text-muted-foreground [&_svg]:size-3.5">{leading}</span>
        <input
          ref={inputRef}
          value={shown}
          placeholder="Search or enter a URL"
          aria-label="Address"
          role="combobox"
          aria-expanded={open}
          aria-controls="omnibox-list"
          spellCheck={false}
          autoComplete="off"
          onFocus={(e) => {
            setValue(url)
            setEditing(true)
            requestAnimationFrame(() => e.target.select())
          }}
          onBlur={() => setTimeout(() => setEditing(false), 120)}
          onChange={(e) => {
            setValue(e.target.value)
            setSelected(-1)
            if (!e.target.value.trim()) setSuggestions([])
          }}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        />
        {url && (
          <button
            onClick={() => remote.send({ t: 'bookmark', url: tab?.url, title: tab?.title })}
            aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
            aria-pressed={bookmarked}
            className="grid size-6 place-items-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Star className={cn('size-3.5', bookmarked && 'fill-warning text-warning')} />
          </button>
        )}
      </div>
      {open && (
        <ul id="omnibox-list" role="listbox" className="absolute inset-x-0 top-9 z-40 overflow-hidden rounded-lg border bg-popover p-1 shadow-lg">
          <li role="option" aria-selected={selected < 0} className={cn('flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px]', selected < 0 && 'bg-accent')}>
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{value}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">Enter to open or search {engine}</span>
          </li>
          {suggestions.map((s, i) => (
            <li key={s.url} role="option" aria-selected={selected === i}>
              <button
                onMouseDown={(e) => {
                  e.preventDefault()
                  go(s.url)
                }}
                className={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] outline-none hover:bg-accent', selected === i && 'bg-accent')}
              >
                <Favicon src={originIcon(s.url)} className="shrink-0" />
                <span className="max-w-[55%] truncate">{s.title || displayUrl(s.url)}</span>
                <span className="min-w-0 truncate text-xs text-muted-foreground">{displayUrl(s.url)}</span>
                {s.bookmarked && <Star className="ml-auto size-3 shrink-0 fill-warning text-warning" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
