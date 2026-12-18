import { Copy, EyeOff, Layers, Loader2, Plus, RotateCw, VenetianMask, X } from 'lucide-react'
import { Favicon } from '@/components/browser/favicon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { displayUrl } from '@/lib/api'
import { useBrowserState } from '@/lib/hooks'
import { remote, type Tab } from '@/lib/remote'
import { cn } from '@/lib/utils'

function TabItem({ tab }: { tab: Tab }) {
  const close = (e: { stopPropagation: () => void }) => {
    e.stopPropagation()
    remote.send({ t: 'tab-close', id: tab.id })
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        role="tab"
        aria-selected={tab.active}
        tabIndex={0}
        title={tab.url}
        onClick={() => remote.send({ t: 'tab-select', id: tab.id })}
        onKeyDown={(e) => e.key === 'Enter' && remote.send({ t: 'tab-select', id: tab.id })}
        onAuxClick={(e) => e.button === 1 && close(e)}
        className={cn(
          'group relative flex h-8 min-w-0 flex-[0_1_200px] cursor-default items-center gap-1.5 rounded-t-md pr-1 pl-2.5 text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-ring',
          tab.active
            ? 'border-x border-t bg-background text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-px after:bg-background'
            : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
        )}
      >
        {tab.loading ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : tab.incognito ? (
          <VenetianMask className="size-3.5 shrink-0 text-incognito" />
        ) : (
          <Favicon src={tab.favicon} className="shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate">{tab.title || displayUrl(tab.url) || 'New tab'}</span>
        <button
          onClick={close}
          aria-label={`Close ${tab.title || 'tab'}`}
          className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground opacity-0 outline-none group-hover:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-aria-selected:opacity-100"
        >
          <X className="size-3" />
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onClick={() => remote.send({ t: 'reload', id: tab.id })}><RotateCw /> Reload</ContextMenuItem>
        <ContextMenuItem onClick={() => remote.send({ t: 'tab-duplicate', id: tab.id })}><Copy /> Duplicate</ContextMenuItem>
        <ContextMenuItem onClick={() => remote.send({ t: 'tab-background', id: tab.id })}><EyeOff /> Run in background</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => remote.send({ t: 'tab-close-others', id: tab.id })}>Close other tabs</ContextMenuItem>
        <ContextMenuItem onClick={close} variant="destructive"><X /> Close tab</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function BackgroundTabs({ tabs }: { tabs: Tab[] }) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button variant="ghost" size="sm" className="mb-1 gap-1.5 px-2 font-normal text-muted-foreground" aria-label={`${tabs.length} tabs running in the background`} />
              }
            />
          }
        >
          <Layers />
          <span className="tabular">{tabs.length}</span>
        </TooltipTrigger>
        <TooltipContent>Running in background</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80 gap-0 p-0">
        <div className="border-b px-3 py-2.5">
          <p className="font-medium">Running in background</p>
          <p className="text-xs text-muted-foreground">These tabs keep running after you close this page.</p>
        </div>
        <ul className="max-h-72 overflow-y-auto p-1">
          {tabs.map((tab) => (
            <li key={tab.id} className="flex items-center gap-2 rounded-md py-1 pr-1 pl-2 hover:bg-accent">
              <Favicon src={tab.favicon} className="shrink-0" />
              <button className="min-w-0 flex-1 truncate text-left text-[13px] outline-none" onClick={() => remote.send({ t: 'tab-select', id: tab.id })}>
                {tab.title || displayUrl(tab.url)}
              </button>
              <Button variant="ghost" size="icon-xs" aria-label="Stop this tab" onClick={() => remote.send({ t: 'tab-close', id: tab.id })}>
                <X />
              </Button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

export function TabStrip() {
  const state = useBrowserState()
  const tabs = state?.tabs ?? []
  const foreground = tabs.filter((t) => !t.background)
  const background = tabs.filter((t) => t.background)

  return (
    <div className="flex h-10 shrink-0 items-end gap-0.5 border-b bg-muted/50 px-2" role="tablist" aria-label="Open tabs">
      <div className="flex min-w-0 flex-1 items-end gap-0.5 overflow-hidden">
        {foreground.map((tab) => <TabItem key={tab.id} tab={tab} />)}
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="mb-1 shrink-0" aria-label="New tab" onClick={() => remote.send({ t: 'tab-new' })} />}>
            <Plus />
          </TooltipTrigger>
          <TooltipContent>New tab <span className="opacity-60">Alt T</span></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="mb-1 shrink-0 hover:text-incognito" aria-label="New incognito tab" onClick={() => remote.send({ t: 'tab-new', incognito: true })} />}>
            <VenetianMask />
          </TooltipTrigger>
          <TooltipContent>New incognito tab <span className="opacity-60">Alt Shift N</span></TooltipContent>
        </Tooltip>
      </div>
      {background.length > 0 && <BackgroundTabs tabs={background} />}
      {tabs.some((t) => t.incognito) && (
        <Badge variant="outline" className="mb-2 hidden gap-1 text-incognito lg:inline-flex">
          <VenetianMask className="size-3" /> Incognito on
        </Badge>
      )}
    </div>
  )
}
