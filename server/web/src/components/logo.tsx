export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <rect width="24" height="24" rx="6" className="fill-foreground" />
      <circle cx="12" cy="12" r="6" fill="none" strokeWidth="2" className="stroke-background" />
      <circle cx="12" cy="12" r="2" className="fill-background" />
    </svg>
  )
}
