# GhostDock design

Real shadcn/ui components (Base UI primitives) on Tailwind v4. Tokens live in `server/web/src/index.css`.

- **Colour:** neutral greys with no accent on controls. The primary action is the foreground colour, as on Vercel. Blue is for focus and loading only. Green, amber and red are for status. Purple means incognito and nothing else.
- **Theme:** light and dark, following the system by default.
- **Type:** Geist for UI, Geist Mono for URLs, commands, logs and live numbers. Body 14px, dense controls 13px, headings 20px semibold.
- **Shape:** 8px radius, 1px borders, no shadows except floating layers.
- **Navigation:** underlined tabs in a 48px header.
- **Lists:** bordered rows with dividers, not cards.
- **Logs:** near-black in both themes.
- **Overlays:** sheets for side tasks, alert dialogs only for destructive or page-blocking moments.
