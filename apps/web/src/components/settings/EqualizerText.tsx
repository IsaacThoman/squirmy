import { formatEqualizerApo, parseEqualizerApo } from '@squirmy/client-core'
import type { ParametricFilter } from '@squirmy/contracts'
import { Check, Copy, FileUp } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DialogContent, DialogForm } from '@/components/ui/dialog'
import { Field, Textarea } from '@/components/ui/input'
import { plural } from '@/lib/format'
import { EqualizerGraph } from './EqualizerGraph'

type TextCurve = { filters: ParametricFilter[]; preampDb: number | null }

export function ImportEqualizerDialog({ onImport, replace }: { onImport: (curve: TextCurve) => void; replace: boolean }) {
  const id = useId()
  const picker = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string>()
  const result = parseEqualizerApo(text)
  const read = (file: File) => {
    setReading(true)
    setError(undefined)
    const reader = new FileReader()
    reader.onload = () => setText(String(reader.result))
    reader.onerror = () => setError('Couldn’t read this file. Try pasting the text instead.')
    reader.onloadend = () => setReading(false)
    reader.readAsText(file)
  }
  return (
    <DialogContent title="Import EQ" description="Paste parametric filters from Equalizer APO, AutoEq or Squiglink, or choose a .txt file.">
      <DialogForm pending={reading} disabled={!text.trim()} errors={{ form: error }} submitLabel="Import"
        onSubmit={() => {
          if (!result.ok) return setError(result.error)
          const { filters, preampDb } = result.value
          onImport({ filters, preampDb })
        }}>
        <Field htmlFor={id} label="Equalizer APO text">
          <Textarea id={id} autoFocus disabled={reading} value={text} className="h-40 resize-y font-mono md:text-xs"
            placeholder="Filter 1: ON PK Fc 1000 Hz Gain -2.5 dB Q 1.41"
            onChange={event => { setText(event.target.value); setError(undefined) }} />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <input hidden ref={picker} type="file" accept=".txt,text/plain" aria-label="Equalizer APO file"
            onChange={event => {
              const file = event.target.files?.[0]
              if (file) read(file)
              event.target.value = ''
            }} />
          <Button size="sm" variant="outline" disabled={reading} onClick={() => picker.current?.click()}><FileUp aria-hidden />Choose .txt file</Button>
          {result.ok && <span role="status" className="text-xs text-muted-foreground">
            {plural(result.value.filters.length, 'filter')}{result.value.truncated > 0 && ` · Skipping the last ${plural(result.value.truncated, 'filter')}`}
          </span>}
        </div>
        {result.ok && (
          <div className="rounded-xl border bg-card/40 p-2">
            <EqualizerGraph filters={result.value.filters} />
          </div>
        )}
        <p className="text-xs text-muted-foreground">{replace
          ? 'This replaces the current filters and preamp. You can revert before saving.'
          : 'This replaces the Custom curve on this output. Save it as a new profile to keep a copy.'}</p>
      </DialogForm>
    </DialogContent>
  )
}

export function CopyEqualizer({ curve }: { curve: TextCurve }) {
  const [result, setResult] = useState<'copied' | 'manual'>()
  useEffect(() => {
    if (result !== 'copied') return
    const timer = setTimeout(() => setResult(undefined), 2000)
    return () => clearTimeout(timer)
  }, [result])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatEqualizerApo(curve))
      setResult('copied')
    } catch {
      // A server reached over plain HTTP may have no Clipboard API.
      setResult('manual')
    }
  }
  return <>
    <Button size="sm" variant="ghost" onClick={() => void copy()} aria-live="polite">
      {result === 'copied' ? <><Check aria-hidden />Copied</> : <><Copy aria-hidden />Copy .txt</>}
    </Button>
    {result === 'manual' && <div className="w-full space-y-2">
      <p role="status" className="text-xs text-muted-foreground">Use your device’s Copy command to copy the selected text.</p>
      <Textarea readOnly autoFocus onFocus={event => event.target.select()} aria-label="Equalizer APO text" className="h-32 font-mono md:text-xs" value={formatEqualizerApo(curve)} />
    </div>}
  </>
}
