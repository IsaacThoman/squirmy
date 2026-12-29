import type { MockProvider, MockSettings } from '@squirmy/adapter-mock'
import type { SquirmySocket } from '@squirmy/client-core/socket'
import type { ProviderResolveItem } from '@squirmy/contracts'

export type FetchGate = {
  beforeFetch: NonNullable<MockSettings['beforeFetch']>
  /** Lets every blocked (and future) matching fetch proceed. */
  release: () => void
  /** Unblocks every waiting fetch with an error so abandoned provider work stops at once. */
  abort: () => void
  /** Resolves once at least `count` matching fetches have reached the gate. */
  waitEntered: (count?: number, timeoutMs?: number) => Promise<void>
  readonly entered: number
}

/**
 * Deterministic synchronization gate for `MockProvider.settings.beforeFetch`.
 * Holds matching fetches until `release()` or `abort()` (or provider shutdown via `signal`),
 * replacing arbitrary `delayMs` sleeps in acquisition and session tests.
 */
export function createFetchGate(match: (item: ProviderResolveItem) => boolean = () => true): FetchGate {
  let resolveGate!: () => void
  let rejectGate!: (error: Error) => void
  let settled = false
  let entered = 0
  const entryWaiters: Array<() => void> = []

  const gate = new Promise<void>((resolve, reject) => {
    resolveGate = () => {
      if (settled) return
      settled = true
      resolve()
    }
    rejectGate = (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    }
  })
  // Prevent unhandled rejections if `abort()` runs when no fetch is awaiting the gate.
  gate.catch(() => {})

  const beforeFetch: NonNullable<MockSettings['beforeFetch']> = async (item, { signal }) => {
    if (!match(item)) return
    entered += 1
    while (entryWaiters.length) entryWaiters.shift()!()
    if (settled) return gate
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error('Provider closed while waiting at fetch gate'))
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      gate.then(
        () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  return {
    beforeFetch,
    release: resolveGate,
    abort: () => rejectGate(new Error('Fetch gate aborted by test cleanup')),
    get entered() {
      return entered
    },
    waitEntered: async (count = 1, timeoutMs = 10_000) => {
      const deadline = performance.now() + timeoutMs
      while (entered < count) {
        const remaining = deadline - performance.now()
        if (remaining <= 0) throw new Error(`Timed out waiting for ${count} gated fetch(es); saw ${entered}`)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            const idx = entryWaiters.indexOf(wake)
            if (idx >= 0) entryWaiters.splice(idx, 1)
            resolve()
          }, remaining)
          const wake = () => {
            clearTimeout(timer)
            resolve()
          }
          entryWaiters.push(wake)
        })
      }
    },
  }
}

/** Installs a `FetchGate` on `mock.settings.beforeFetch` and tracks it for cleanup. */
export function attachFetchGate(
  mock: MockProvider,
  gates: FetchGate[],
  match: (item: ProviderResolveItem) => boolean = () => true,
): FetchGate {
  const gate = createFetchGate(match)
  gates.push(gate)
  mock.settings.beforeFetch = gate.beforeFetch
  return gate
}

/**
 * Waits for a FIFO `time:sync` ack on `socket`, proving every server event emitted on that
 * socket before this call has been delivered to client listeners.
 */
export async function flushSocket(socket: SquirmySocket, timeoutMs = 5_000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket flush timed out')), timeoutMs)
    socket.emit('time:sync', Date.now(), () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
