import { type ChildProcess, execFile } from 'node:child_process'

const INITIAL_RETRY_MS = 2000
const MAX_RETRY_MS = 30_000

/**
 * Turns an ALSA mixer control for the session's volume, so the samples reach the DAC unscaled
 * and its own (often analog) volume does the work. One `amixer` runs at a time; the latest
 * volume wins.
 */
export function alsaMixer(control: string, card: string | undefined, onLog: (message: string, error?: unknown) => void) {
  let running: ChildProcess | undefined
  let retry: NodeJS.Timeout | undefined
  let retryMs = INITIAL_RETRY_MS
  let closed = false
  let wanted: number | null = null
  let applied: number | null = null
  const next = () => {
    if (closed || running || retry || wanted === null || wanted === applied) return
    const percent = wanted
    // -M maps the percentage to how loud it sounds, as desktop volume sliders do.
    running = execFile('amixer', ['-q', '-M', ...(card ? ['-c', card] : []), 'sset', control, `${percent}%`], error => {
      running = undefined
      if (closed) return
      if (error) {
        // A missing control fails immediately. Keep just the latest volume while the DAC is away.
        applied = null
        onLog(`Could not set the ${control} mixer control`, error)
        retry = setTimeout(() => {
          retry = undefined
          next()
        }, retryMs).unref()
        retryMs = Math.min(MAX_RETRY_MS, retryMs * 2)
        return
      }
      retryMs = INITIAL_RETRY_MS
      applied = percent
      next()
    })
  }
  return {
    /** Volume from 0 to 1. */
    set(volume: number) {
      wanted = Math.round(Math.max(0, Math.min(1, volume)) * 100)
      next()
    },
    close() {
      closed = true
      clearTimeout(retry)
      running?.kill()
    },
  }
}
