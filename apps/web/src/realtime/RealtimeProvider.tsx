import { RealtimeBatch } from '@squirmy/client-core'
import { HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS, queryKeys } from '@squirmy/contracts/runtime'
import type { EntityChanges, ServerEvent } from '@squirmy/contracts'
import { onlineManager, useQueryClient, type Query } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { installInfiniteTrimGuard, trimInfiniteQueries } from '@/api/queries'
import { useApi, useSocketFactory } from '@/api/services'
import { useIsExternal } from '@/auth/external'
import { applyChanges } from './apply-changes'
import { RealtimeContext, type Realtime } from './realtime-context'

/** How long the socket may be down before the shell says so; brief blips stay invisible. */
export const DOWN_AFTER_MS = 3000
/** Retry delay after the server refused the handshake, which socket.io does not retry itself. */
const REFUSED_RETRY_MS = 5000
/**
 * How long invalidations and changes are collected before they are applied: a scan or an
 * album arriving track by track sends many, and each query is refetched once per batch.
 */
export const BATCH_MS = 100

/** A socket that has heard no ping for this long is dead, whatever it believes: the server pings every few seconds. */
export const STALE_AFTER_MS = HEARTBEAT_INTERVAL_MS + HEARTBEAT_TIMEOUT_MS

/** Queries whose answers are static or explicitly invalidated by the server, never refetched blindly on reconnect. */
const RECONNECT_EXCLUDED_ROOTS = new Set<unknown>(['lyrics', 'setup-status'])
/** Query roots whose mutations are recorded in `sync_changes` (`seq`). */
const SYNC_COVERED_ROOTS = new Set<unknown>(['library', 'likes', 'playlists', 'album', 'artist', 'track', 'mixes'])

function shouldInvalidateOnReconnect(query: Query): boolean {
  if (RECONNECT_EXCLUDED_ROOTS.has(query.queryKey[0])) return false
  const activeObservers = query.observers.filter(observer => observer.options.enabled !== false)
  if (activeObservers.length > 0 && activeObservers.every(observer => observer.options.staleTime === Infinity)) {
    return false
  }
  return true
}

/**
 * One socket.io connection for the signed-in user, authenticated by the session cookie.
 * `invalidate` messages refresh the matching queries and `changes` patch the entities they
 * name where they are cached (see `applyChanges`), both collected for `BATCH_MS` first;
 * `event` messages go to `useServerEvent` subscribers, and the socket itself is shared
 * through the context so the session client can run on the same connection.
 *
 * The socket is also what lists this tab among the user's devices (see "Presence" in the
 * session contract), so it follows the page's lifecycle: closed at once when the page goes
 * away or the browser freezes it, rather than left for the server to notice the silence,
 * and opened again when the page comes back. A tab that is only hidden stays connected
 * and answers the server's pings from the socket's message handler, which browsers do not
 * throttle the way they throttle timers, so it stays listed while it can still play.
 */
const externalRealtime: Realtime = { socket: null, connected: true, down: false, subscribe: () => () => {} }

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const external = useIsExternal()
  if (external) return <RealtimeContext value={externalRealtime}>{children}</RealtimeContext>
  return <SocketRealtimeProvider>{children}</SocketRealtimeProvider>
}

function SocketRealtimeProvider({ children }: { children: ReactNode }) {
  const api = useApi()
  const createSocket = useSocketFactory()
  const queryClient = useQueryClient()
  const [socket] = useState(createSocket)
  const [connected, setConnected] = useState(false)
  const [down, setDown] = useState(false)
  const [listeners] = useState(() => new Set<(event: ServerEvent) => void>())

  useEffect(() => {
    installInfiniteTrimGuard(queryClient)
    const batch = new RealtimeBatch(({ keys, changes }) => {
      // Patches first: a list refetched in the same batch then starts from patched rows.
      if (changes.length > 0) applyChanges(queryClient, changes)
      for (const queryKey of keys.get('refetch') ?? []) {
        trimInfiniteQueries(queryClient, { queryKey }, 1)
        void queryClient.invalidateQueries({ queryKey })
      }
    }, BATCH_MS)
    let everConnected = false
    let lastSeq: bigint | null = null
    let reconnectGen = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    const observeSeq = (seq?: string) => {
      if (!seq) return
      try {
        const next = BigInt(seq)
        if (lastSeq === null || next > lastSeq) lastSeq = next
      } catch {
        // Ignore malformed seq values.
      }
    }
    const recheckSession = () => queryClient.invalidateQueries({ queryKey: queryKeys.me(), exact: true })
    const invalidateAfterReconnect = (predicate: (query: Query) => boolean) => {
      trimInfiniteQueries(queryClient, { predicate }, 1)
      void queryClient.invalidateQueries({ predicate })
    }
    const onConnect = () => {
      clearTimeout(retry)
      retry = undefined
      // A self-hosted server on the LAN can be reachable even without internet.
      onlineManager.setOnline(true)
      setConnected(true)
      setDown(false)
      // Refresh stale state after a drop without refetching immutable queries or walking 50+ pages.
      if (everConnected) {
        batch.clear()
        const gen = ++reconnectGen
        const since = lastSeq
        const checkSync = since !== null ? api?.sync?.changes : undefined
        if (checkSync) {
          void checkSync({ since: since!.toString() }).then(
            result => {
              if (gen !== reconnectGen) return
              observeSeq(result.seq)
              const syncUnchanged = !result.resync
                && result.seq === since!.toString()
                && result.library === null
                && result.liked === null
                && result.albums.length === 0
                && result.artists.length === 0
                && result.playlists.length === 0
                && result.mixes.length === 0
                && result.tracks.length === 0
                && result.likes.length === 0
                && result.removedAlbums.length === 0
                && result.removedArtists.length === 0
                && result.removedPlaylists.length === 0
                && result.removedMixes.length === 0
              invalidateAfterReconnect(syncUnchanged
                ? query => shouldInvalidateOnReconnect(query) && !SYNC_COVERED_ROOTS.has(query.queryKey[0])
                : shouldInvalidateOnReconnect)
            },
            () => {
              if (gen !== reconnectGen) return
              invalidateAfterReconnect(shouldInvalidateOnReconnect)
            },
          )
        } else {
          invalidateAfterReconnect(shouldInvalidateOnReconnect)
        }
      }
      everConnected = true
    }
    const onDisconnect = (reason: string) => {
      setConnected(false)
      // The server closes sockets whose session changed (role, password, disabled). Recheck
      // the session; reconnecting then either succeeds or is refused and signs out.
      if (reason === 'io server disconnect') {
        void recheckSession()
        socket.connect()
      }
    }
    const onConnectError = () => {
      if (socket.active) return
      void recheckSession()
      clearTimeout(retry)
      retry = setTimeout(() => {
        retry = undefined
        socket.connect()
      }, REFUSED_RETRY_MS)
    }
    const onInvalidate = ({ keys, seq }: { keys: readonly (readonly unknown[])[]; seq?: string }) => {
      observeSeq(seq)
      batch.invalidate(keys)
    }
    const onChanges = ({ changes, seq }: EntityChanges) => {
      observeSeq(seq)
      batch.change(changes)
    }
    const onEvent = (event: ServerEvent) => {
      for (const listener of [...listeners]) listener(event)
    }
    // Closed (tab closed, navigated away, or into the back/forward cache) or frozen to save
    // power: the page can answer nothing until it is back, so it leaves the list now.
    let parked = false
    const park = () => {
      parked = true
      clearTimeout(retry)
      retry = undefined
      socket.disconnect()
    }
    const unpark = () => {
      if (!parked) return
      parked = false
      clearTimeout(retry)
      retry = undefined
      socket.connect()
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) unpark()
    }
    // After a laptop sleeps or a phone switches networks in the background, the socket can
    // believe it is open long after the server closed it; socket.io's own check runs on a
    // timer that a sleeping or hidden page runs late.
    let lastHeard = Date.now()
    const heard = () => {
      lastHeard = Date.now()
    }
    const renew = (requireVisible: boolean) => {
      if (requireVisible && document.visibilityState !== 'visible') return
      if (parked) {
        if (document.visibilityState === 'visible') unpark()
        return
      }
      if (!socket.connected) {
        if (!socket.active) {
          clearTimeout(retry)
          retry = undefined
          socket.connect()
        }
        return
      }
      if (Date.now() - lastHeard <= STALE_AFTER_MS) return
      socket.disconnect()
      socket.connect()
    }
    const onVisibilityChange = () => renew(true)
    const onOnline = () => renew(false)
    socket.on('connect', onConnect)
    socket.on('connect', heard)
    socket.on('disconnect', onDisconnect)
    socket.on('connect_error', onConnectError)
    socket.on('invalidate', onInvalidate)
    socket.on('changes', onChanges)
    socket.on('event', onEvent)
    socket.io.on('ping', heard)
    addEventListener('pagehide', park)
    addEventListener('pageshow', onPageShow)
    document.addEventListener('freeze', park)
    document.addEventListener('resume', unpark)
    document.addEventListener('visibilitychange', onVisibilityChange)
    addEventListener('online', onOnline)
    socket.connect()
    return () => {
      reconnectGen += 1
      clearTimeout(retry)
      removeEventListener('pagehide', park)
      removeEventListener('pageshow', onPageShow)
      document.removeEventListener('freeze', park)
      document.removeEventListener('resume', unpark)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      removeEventListener('online', onOnline)
      socket.io.off('ping', heard)
      socket.off('connect', heard)
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('connect_error', onConnectError)
      socket.off('invalidate', onInvalidate)
      socket.off('changes', onChanges)
      socket.off('event', onEvent)
      batch.clear()
      socket.disconnect()
    }
  }, [api, socket, queryClient, listeners])

  useEffect(() => {
    if (connected) return
    const timer = setTimeout(() => setDown(true), DOWN_AFTER_MS)
    return () => clearTimeout(timer)
  }, [connected])

  const value = useMemo<Realtime>(() => ({
    socket,
    connected,
    down,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }), [socket, connected, down, listeners])

  return <RealtimeContext value={value}>{children}</RealtimeContext>
}
