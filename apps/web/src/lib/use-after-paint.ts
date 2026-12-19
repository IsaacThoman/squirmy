import { useEffect, useState } from 'react'

/**
 * False until right after the first paint, so low-priority background reads (sidebar activity,
 * wantlist, cache pins, playlist folders) do not contend with initial boot rendering and queries.
 */
export function useAfterPaint(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setReady(true), 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [])
  return ready
}
