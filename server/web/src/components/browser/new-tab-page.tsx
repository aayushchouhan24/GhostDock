import { VenetianMask } from 'lucide-react'
import { Favicon, originIcon } from '@/components/browser/favicon'
import { displayUrl } from '@/lib/api'
import { useActiveTab, useBrowserState } from '@/lib/hooks'
import { remote } from '@/lib/remote'

export function NewTabPage() {
  const state = useBrowserState()
  const tab = useActiveTab()
  const seen = new Set<string>()
  const sites = [...(state?.bookmarks ?? []), ...(state?.topSites ?? [])]
    .filter((site) => {
      const origin = originIcon(site.url)
      if (seen.has(origin)) return false
      seen.add(origin)
      return true
    })
    .slice(0, 8)

  if (tab?.incognito) {
    return (
      <div className="absolute inset-0 overflow-y-auto bg-background">
        <div className="mx-auto max-w-lg px-6 py-20">
          <VenetianMask className="size-7 text-incognito" />
          <h2 className="mt-4 text-xl font-semibold tracking-tight">You're incognito</h2>
          <p className="mt-2 leading-relaxed text-muted-foreground">
            Pages opened here share a private session. Cookies and site data are deleted when you close the last incognito tab, and nothing is added to your history.
          </p>
          <p className="mt-3 leading-relaxed text-muted-foreground">
            Downloads stay on the server, and sites can still see this server's IP address.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 overflow-y-auto bg-background">
      <div className="mx-auto max-w-2xl px-6 py-20">
        <h2 className="text-xl font-semibold tracking-tight">New tab</h2>
        {sites.length > 0 ? (
          <ul className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {sites.map((site) => (
              <li key={site.url}>
                <button
                  onClick={() => remote.send({ t: 'nav', url: site.url })}
                  className="flex h-full w-full flex-col gap-3 rounded-lg border p-3 text-left transition-colors outline-none hover:bg-accent focus-visible:bg-accent"
                >
                  <Favicon src={originIcon(site.url)} className="size-5" />
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-medium">{site.title || displayUrl(site.url)}</span>
                    <span className="block truncate text-xs text-muted-foreground">{displayUrl(new URL(site.url).origin)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-muted-foreground">Type in the address bar to start. Sites you visit and bookmark will appear here.</p>
        )}
      </div>
    </div>
  )
}
