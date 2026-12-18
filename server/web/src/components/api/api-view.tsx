import { Check, Copy, KeyRound } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useOpenAccount } from '@/lib/session'
import { cn } from '@/lib/utils'

const METHOD_STYLE: Record<string, string> = {
  GET: 'text-success',
  POST: 'text-info',
  PATCH: 'text-warning',
  DELETE: 'text-destructive',
}

type Endpoint = [method: string, path: string, description: string]

const BROWSER: Endpoint[] = [
  ['GET', '/api/browser', 'Tabs, viewport, settings and downloads'],
  ['POST', '/api/browser/navigate', '{ "url": "example.com" }'],
  ['POST', '/api/browser/back', 'Also /forward, /reload and /stop'],
  ['POST', '/api/browser/click', '{ "x": 100, "y": 200, "button": "left" }'],
  ['POST', '/api/browser/type', '{ "text": "hello" }'],
  ['POST', '/api/browser/key', '{ "key": "Enter" }'],
  ['POST', '/api/browser/scroll', '{ "deltaY": 600 }'],
  ['POST', '/api/browser/viewport', '{ "width": 1280, "height": 800 }'],
  ['POST', '/api/browser/zoom', '{ "direction": "in" }, or "out" or "reset"'],
  ['POST', '/api/browser/find', '{ "text": "pricing" }'],
  ['POST', '/api/browser/eval', '{ "expression": "document.title" }'],
  ['GET', '/api/browser/screenshot', 'PNG, or ?type=jpeg'],
  ['GET', '/api/browser/content', 'HTML, or ?format=text'],
  ['POST', '/api/browser/pdf', 'Saves the page to Downloads as a PDF'],
  ['POST', '/api/browser/live', '{ "key": "...", "quality": "1080p60", "shape": "landscape", "fit": "fit", "sound": true, "remember": true } streams to YouTube. Quality is 720p, 1080p or 1440p at 30 or 60; shape is landscape or portrait; fit is fit, fill or stretch'],
  ['GET', '/api/browser/live', 'YouTube stream status, frame rate and bitrate'],
  ['DELETE', '/api/browser/live', 'Stop the YouTube stream (/live/key forgets the saved key)'],
]

const TABS: Endpoint[] = [
  ['GET', '/api/browser/tabs', 'List every tab'],
  ['POST', '/api/browser/tabs', '{ "url": "...", "incognito": false, "background": false }'],
  ['POST', '/api/browser/tabs/:id/select', 'Show a tab'],
  ['POST', '/api/browser/tabs/:id/background', 'Keep it running, out of the tab strip'],
  ['DELETE', '/api/browser/tabs/:id', 'Close a tab'],
]

const DATA: Endpoint[] = [
  ['GET', '/api/browser/history', 'The latest 500 visits'],
  ['DELETE', '/api/browser/history', 'Clear history'],
  ['GET', '/api/browser/bookmarks', 'List bookmarks'],
  ['POST', '/api/browser/bookmarks', '{ "url": "...", "title": "..." } toggles a bookmark'],
  ['GET', '/api/browser/downloads', 'List downloads'],
  ['GET', '/api/browser/downloads/:id/file', 'Fetch a downloaded file'],
  ['DELETE', '/api/browser/downloads/:id', 'Delete a download from the server'],
  ['GET', '/api/browser/settings', 'Current settings'],
  ['PATCH', '/api/browser/settings', '{ "searchEngine": "bing", "quality": "fast", "size": { "width": 1920, "height": 1080 } } (size null follows the window)'],
]

const APPS: Endpoint[] = [
  ['GET', '/api/apps', 'List apps'],
  ['POST', '/api/apps', 'Deploy a zip (multipart form)'],
  ['POST', '/api/apps/github', '{ "name": "...", "repo": "owner/name", "branch": "main", "rootDir": "" }'],
  ['POST', '/api/apps/:name/pull', 'Redeploy the latest commit'],
  ['POST', '/api/apps/:name/autodeploy', 'Deploy on every push (DELETE turns it off)'],
  ['PATCH', '/api/apps/:name', 'Change commands, port and variables'],
  ['POST', '/api/apps/:name/rebuild', 'Rebuild the code on the server'],
  ['GET', '/api/apps/:name/files', 'List files, or ?path= to read one'],
  ['PUT', '/api/apps/:name/files', '{ "path": "...", "content": "..." }'],
  ['GET', '/api/apps/:name', 'One app'],
  ['POST', '/api/apps/:name/restart', 'Also /start and /stop'],
  ['GET', '/api/apps/:name/logs', '?kind=build or app, &lines=400'],
  ['DELETE', '/api/apps/:name', 'Remove an app and its files'],
]

const GITHUB: Endpoint[] = [
  ['GET', '/api/github', 'Connection status'],
  ['GET', '/api/github/login', 'Starts GitHub sign-in (open in a browser)'],
  ['GET', '/api/github/connect', 'Creates the GitHub App (open in a browser)'],
  ['DELETE', '/api/github', 'Forget the GitHub App on this server'],
  ['GET', '/api/github/repos', 'Repos the GitHub App was given'],
]

const SECTIONS = [
  ['auth', 'Authentication'],
  ['control', 'Control the browser'],
  ['automation', 'Playwright and Puppeteer'],
  ['deploy', 'Deploy a project'],
  ['endpoints', 'Endpoints'],
]

function Code({ children }: { children: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard?.writeText(children).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="group relative mt-3">
      <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3 pr-10 font-mono text-xs leading-relaxed">{children}</pre>
      <Button variant="ghost" size="icon-xs" onClick={copy} aria-label="Copy code" className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100">
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  )
}

function Endpoints({ title, rows }: { title: string; rows: Endpoint[] }) {
  return (
    <>
      <h3 className="mt-6 mb-2 font-medium">{title}</h3>
      <ul className="divide-y overflow-hidden rounded-lg border">
        {rows.map(([method, path, description]) => (
          <li key={method + path} className="grid gap-x-4 gap-y-0.5 px-3 py-2 sm:grid-cols-[60px_minmax(0,1fr)_minmax(0,1fr)] sm:items-baseline">
            <span className={cn('font-mono text-xs font-medium', METHOD_STYLE[method])}>{method}</span>
            <code className="font-mono text-xs break-all">{path}</code>
            <span className="text-[13px] text-muted-foreground">{description}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 pt-10 first:pt-0">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  )
}

export function ApiView() {
  const openAccount = useOpenAccount()
  const base = location.origin
  const host = location.host

  return (
    <div className="h-full overflow-y-auto" id="api-scroll">
      <div className="flex gap-10 p-6">
        <nav className="sticky top-6 hidden h-fit w-44 shrink-0 md:block" aria-label="On this page">
          <ul className="grid gap-0.5">
            {SECTIONS.map(([id, label]) => (
              <li key={id}>
                <button onClick={() => document.getElementById(id)?.scrollIntoView()} className="w-full rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent">
                  {label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <article className="min-w-0 flex-1 pb-16 text-[14px] leading-relaxed">
          <Section id="auth" title="Authentication">
            <p className="mt-2 text-muted-foreground">Create an API key and send it as a Bearer header on every request, WebSockets included. A key can do what you can, and keys are never accepted in a URL.</p>
            <Button className="mt-3" onClick={() => openAccount('keys')}><KeyRound /> Create API key</Button>
            <Code>{`export TOKEN=thk_your-api-key
curl -H "Authorization: Bearer $TOKEN" ${base}/api/browser`}</Code>
          </Section>
          <Section id="control" title="Control the browser">
            <p className="mt-2 text-muted-foreground">Everything in the Browser tab is available over HTTP, against the same live session.</p>
            <Code>{`curl -X POST ${base}/api/browser/navigate \\
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \\
  -d '{"url":"example.com"}'

curl -H "Authorization: Bearer $TOKEN" ${base}/api/browser/screenshot -o page.png`}</Code>
          </Section>
          <Section id="automation" title="Playwright and Puppeteer">
            <p className="mt-2 text-muted-foreground">The CDP socket gives full automation against the browser you see in the panel. It needs an admin account, because it reaches every profile.</p>
            <Code>{`import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('wss://${host}/cdp', {
  headers: { authorization: 'Bearer ' + process.env.TOKEN },
});
const page = browser.contexts()[0].pages()[0];
console.log(await page.title());`}</Code>
          </Section>
          <Section id="deploy" title="Deploy a project">
            <Code>{`curl -X POST ${base}/api/apps/github -H "Authorization: Bearer $TOKEN" \\
  -H "content-type: application/json" \\
  -d '{"name":"my-app","repo":"owner/repo","branch":"main"}'`}</Code>
            <Code>{`curl -X POST ${base}/api/apps -H "Authorization: Bearer $TOKEN" \\
  -F name=my-app -F zip=@project.zip \\
  -F startCmd="node server.js" -F env="API_KEY=abc"`}</Code>
            <p className="mt-3 text-muted-foreground">Apps go live at <code className="font-mono text-xs">https://&lt;name&gt;.{host}</code>. App URLs are public; only this panel needs the token.</p>
          </Section>
          <Section id="endpoints" title="Endpoints">
            <Endpoints title="Browser" rows={BROWSER} />
            <Endpoints title="Tabs" rows={TABS} />
            <Endpoints title="History, bookmarks, downloads and settings" rows={DATA} />
            <Endpoints title="Apps" rows={APPS} />
            <Endpoints title="GitHub" rows={GITHUB} />
          </Section>
        </article>
      </div>
    </div>
  )
}
