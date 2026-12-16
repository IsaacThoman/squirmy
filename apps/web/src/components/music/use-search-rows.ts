import { useId, useRef, type KeyboardEvent } from 'react'

/** Move through primary row actions, skipping stale results and unavailable downloads. */
export function useSearchRows(onEnter?: (first: HTMLElement) => void) {
  const fieldId = useId()
  const rows = useRef<HTMLDivElement>(null)
  const controls = () => [...(rows.current?.querySelectorAll<HTMLElement>('[data-search-row]:not(:disabled)') ?? [])]
    .filter(control => !control.closest('[inert]'))
  const onFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown' && !(event.key === 'Enter' && onEnter)) return
    const first = controls()[0]
    if (!first) return
    event.preventDefault()
    if (event.key === 'ArrowDown') first.focus()
    else onEnter?.(first)
  }
  const onRowsKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-search-row')) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const list = controls()
    const at = list.indexOf(event.target)
    const next = event.key === 'ArrowDown' ? list[at + 1]
      : event.key === 'ArrowUp' ? (at > 0 ? list[at - 1] : document.getElementById(fieldId))
        : event.key === 'Home' ? list[0] : list.at(-1)
    if (!next) return
    event.preventDefault()
    next.focus()
  }
  return { fieldId, rows, onFieldKeyDown, onRowsKeyDown }
}
