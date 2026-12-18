import { Globe } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/utils'

export function Favicon({ src, className }: { src?: string; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src) return <Globe className={cn('size-3.5 text-muted-foreground', className)} />
  return (
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailed(src)}
      className={cn('size-3.5 rounded-[2px]', className)}
    />
  )
}

export function originIcon(url: string) {
  try {
    return `${new URL(url).origin}/favicon.ico`
  } catch {
    return ''
  }
}
