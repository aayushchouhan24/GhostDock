import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { remote } from '@/lib/remote'

export function FindBar({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('')
  const [count, setCount] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    const off = remote.on<{ count: number }>('found', (m) => setCount(m.count))
    return () => {
      off()
      remote.send({ t: 'find-clear' })
    }
  }, [])

  const find = (backwards = false) => text && remote.send({ t: 'find', text, backwards })

  return (
    <div className="absolute top-2 right-3 z-30 flex h-9 items-center gap-1 rounded-lg border bg-popover pr-1 pl-2.5 shadow-md">
      <input
        ref={inputRef}
        value={text}
        placeholder="Find in page"
        aria-label="Find in page"
        onChange={(e) => {
          setText(e.target.value)
          setCount(null)
          if (e.target.value) remote.send({ t: 'find', text: e.target.value })
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') find(e.shiftKey)
          if (e.key === 'Escape') onClose()
        }}
        className="w-44 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
      />
      <span className="tabular w-16 text-right text-xs text-muted-foreground" role="status">
        {text && count !== null ? `${count} found` : ''}
      </span>
      <Button variant="ghost" size="icon-xs" aria-label="Previous match" onClick={() => find(true)}><ChevronUp /></Button>
      <Button variant="ghost" size="icon-xs" aria-label="Next match" onClick={() => find()}><ChevronDown /></Button>
      <Button variant="ghost" size="icon-xs" aria-label="Close find" onClick={onClose}><X /></Button>
    </div>
  )
}
