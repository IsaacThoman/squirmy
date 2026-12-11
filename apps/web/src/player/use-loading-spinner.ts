import { useEffect, useState } from 'react'

export const LOADING_SPINNER_DELAY_MS = 3000

/** Shows the spinner only after a continuous wait for the same queue entry. */
export function useLoadingSpinner(entryId: string | undefined, waiting: boolean): boolean {
  const waitingEntryId = waiting ? entryId : undefined
  const [wait, setWait] = useState({ entryId: waitingEntryId, visible: false })
  if (wait.entryId !== waitingEntryId) {
    setWait({ entryId: waitingEntryId, visible: false })
  }
  useEffect(() => {
    if (waitingEntryId === undefined) return
    const timer = setTimeout(() => {
      setWait(current => current.entryId === waitingEntryId ? { ...current, visible: true } : current)
    }, LOADING_SPINNER_DELAY_MS)
    return () => clearTimeout(timer)
  }, [waitingEntryId])
  return wait.visible
}
