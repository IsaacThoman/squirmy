import type { Readable } from 'node:stream'

/**
 * Watches a supervisor-owned stdin pipe for a clean shutdown request.
 * Windows has no POSIX SIGTERM for console children, so a desktop supervisor
 * holds stdin open and signals shutdown by writing `shutdown\n` or closing
 * the pipe (which the OS also does if the supervisor crashes).
 */
export function watchSupervisor(input: Readable, onShutdown: () => void): () => void {
  let triggered = false
  let pending = ''

  const cleanup = () => {
    input.off('data', onData)
    input.off('end', trigger)
    input.off('close', trigger)
    input.pause()
  }

  const trigger = () => {
    if (triggered) return
    triggered = true
    cleanup()
    onShutdown()
  }

  const onData = (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const parts = (pending + text).split('\n')
    pending = parts.pop() ?? ''
    // Cap buffered partial lines so unexpected input without newlines cannot grow unbounded.
    if (pending.length > 64) pending = '!'
    for (const line of parts) {
      if (line.replace(/\r$/, '') === 'shutdown') {
        trigger()
        return
      }
    }
  }

  if (input.readableEnded || input.destroyed) {
    trigger()
    return cleanup
  }

  input.on('data', onData)
  input.on('end', trigger)
  input.on('close', trigger)
  input.resume()
  return cleanup
}
