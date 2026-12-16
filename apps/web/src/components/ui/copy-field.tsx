import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from './button'

/** A value to copy, such as a secret shown once or an invite link. */
export function CopyField({ value, label, copyLabel = 'Copy' }: { value: string; label: string; copyLabel?: string }) {
  const [result, setResult] = useState<'copied' | 'manual'>()
  const copied = result === 'copied'
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(undefined), copied ? 2000 : 6000)
    return () => clearTimeout(timer)
  }, [result, copied])
  const select = () => {
    field.current?.focus()
    field.current?.select()
  }
  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value)
      else {
        // HTTP servers on a local network may only support copying the selection during a click.
        select()
        if (!document.execCommand?.('copy')) return setResult('manual')
      }
      setResult('copied')
    } catch {
      select()
      setResult('manual')
    }
  }
  return (
    <>
      {/* The field draws no outline of its own (the box is the field), so the box shows the keyboard's focus. */}
      <div className="flex items-center gap-2 rounded-md border border-input bg-muted/40 p-1 pl-3 transition-[box-shadow,border-color] has-[input:focus-visible]:border-ring has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-ring">
        <input ref={field} readOnly aria-label={label} value={value} onFocus={event => event.target.select()} className="min-w-0 flex-1 truncate bg-transparent font-mono text-sm outline-none" />
        <Button size="sm" variant="primary" onClick={() => void copy()}>
          {copied ? <Check /> : <Copy />}{copied ? 'Copied' : copyLabel}
        </Button>
      </div>
      {result === 'manual' && <p role="status" className="text-sm text-muted-foreground">Text selected. Use your device’s Copy command.</p>}
    </>
  )
}
