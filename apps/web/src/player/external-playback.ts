import { ApiError, type ExternalPlay } from '@squirmy/client-core'

/**
 * The next song must not start on the server before the previous stop arrives.
 * During an outage retain completed plays and only the latest live position in
 * this session. Never persist credentials or replay a different account's queue.
 */
export function externalPlaybackReports(send: (play: ExternalPlay) => Promise<void>) {
  const stops: ExternalPlay[] = []
  let live: ExternalPlay | undefined
  let sending = false
  async function flush() {
    if (sending) return
    sending = true
    try {
      while (navigator.onLine && (stops.length || live)) {
        const next = stops[0] ?? live!
        if (next === live) live = undefined
        try {
          await send(next)
        } catch (error) {
          // Keep an unsent stop for reconnect or the next progress report. A
          // missing song or a revoked permission must not block later plays.
          if (next.state === 'stopped' && error instanceof ApiError &&
            (error.status === 0 || error.status === 429 || error.status >= 500)) break
        }
        if (next.state === 'stopped') stops.shift()
      }
    } finally {
      sending = false
    }
  }
  function report(play: ExternalPlay) {
    if (play.state === 'stopped') {
      live = undefined
      stops.push(play)
    } else live = play
    void flush()
  }
  return { report, flush }
}
