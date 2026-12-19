import { ApiError, LocalSessionTransport, type ExternalAuth, type ExternalPlay } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/api/query-client'
import { ServicesContext } from '@/api/services'
import { claimTabDevice } from '@/lib/device'
import { CrossfadeEngine } from '@/player/engine/crossfade-engine'
import { EngineProvider } from '@/player/engine/EngineProvider'
import { externalPlaybackReports } from '@/player/external-playback'
import { PlayerProvider } from '@/player/PlayerProvider'
import { fakeServices } from '@/test/fake-services'
import { ExternalSessionProvider, useExternalActions, useExternalSession } from './external'
import { createExternalMediaFetch } from './external-url'
import { CurrentUserContext, setSignOutPending, signOutPending, useMe, useSetupStatus } from './session'

const credentials: ExternalAuth = {
  token: 'pwd:fixture',
  account: {
    kind: 'subsonic', username: 'listener', userId: 'listener', serverName: 'Music', version: '1',
    deviceId: 'device', canDownload: true,
  },
}
const ping = async () => Response.json({ 'subsonic-response': { status: 'ok' } })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function Session({ logout }: { logout: () => Promise<{ ok: true }> }) {
  const { connect, disconnect } = useExternalActions()
  const external = useExternalSession()
  const { data: status } = useSetupStatus()
  const { data: user } = useMe()
  return (
    <>
      <output>{status?.serverName} / {user?.username ?? 'signed out'}</output>
      {external ? (
        <CurrentUserContext value={external.user}>
          <EngineProvider elementOnly>
            <PlayerProvider>
              <button onClick={() => void disconnect()}>Disconnect</button>
            </PlayerProvider>
          </EngineProvider>
        </CurrentUserContext>
      ) : (
        <button onClick={() => {
          void connect('https://music.example.com', credentials, { fetch: ping }).then(session => {
            vi.spyOn(session.api.auth, 'logout').mockImplementation(logout)
          })
        }}>Connect</button>
      )}
    </>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('external session boundaries', () => {
  it('blocks redirects before sending credentials to another location', async () => {
    const fetch = vi.fn(async () => new Response('ok'))
    await createExternalMediaFetch('https://music.example.com', fetch)('https://music.example.com/login', {
      method: 'POST', credentials: 'include', redirect: 'follow', body: 'password',
    })
    expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ credentials: 'omit', redirect: 'error' }))
  })

  it('preserves a pending native logout, survives StrictMode, and disconnects before remote logout resolves', async () => {
    await claimTabDevice()
    const { api, services } = fakeServices({ user: null })
    const client = createQueryClient()
    const nativeCheck = deferred<void>()
    api.auth.me.mockImplementation(async () => {
      await nativeCheck.promise
      throw new ApiError(401, 'expired', 'Expired')
    })
    const engine = vi.spyOn(CrossfadeEngine.prototype, 'dispose')
    const transport = vi.spyOn(LocalSessionTransport.prototype, 'dispose')
    const hello = vi.spyOn(LocalSessionTransport.prototype, 'request')
    const pending = deferred<{ ok: true }>()
    const logout = vi.fn(() => pending.promise)
    render(
      <StrictMode>
        <ServicesContext value={services}>
          <QueryClientProvider client={client}>
            <ExternalSessionProvider><Session logout={logout} /></ExternalSessionProvider>
          </QueryClientProvider>
        </ServicesContext>
      </StrictMode>,
    )
    await screen.findByText('Squirmy / signed out')
    setSignOutPending(true)
    fireEvent.click(screen.getByText('Connect'))
    await screen.findByText('Music / listener')
    // The cancelled native request may finish after the external account signed in.
    await act(async () => { nativeCheck.resolve() })
    expect(screen.getByText('Music / listener')).toBeInTheDocument()
    await waitFor(() => expect(hello.mock.calls.some(([event]) => event === 'session:hello')).toBe(true))
    expect(transport).not.toHaveBeenCalled()
    expect(engine).not.toHaveBeenCalled()
    expect(signOutPending()).toBe(true)
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.me() }) })
    expect(signOutPending()).toBe(true)
    expect(logout).not.toHaveBeenCalled()
    expect(screen.getByText('Music / listener')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Disconnect'))
    await screen.findByText('Squirmy / signed out')
    expect(signOutPending()).toBe(true)
    expect(engine).toHaveBeenCalledOnce()
    expect(transport).toHaveBeenCalledOnce()
    expect(logout).toHaveBeenCalledOnce()
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.me() }) })
    expect(api.auth.logout).toHaveBeenCalledOnce()
    expect(signOutPending()).toBe(false)
    pending.resolve({ ok: true })
  })
})

describe('external playback reports', () => {
  const play: ExternalPlay = {
    entryId: 'a', trackId: 'one', state: 'playing', durationMs: 70000,
    positionMs: 0, startedAt: 123, listenedMs: 0,
  }
  const stop: ExternalPlay = { ...play, state: 'stopped', listenedMs: 40000 }
  const next: ExternalPlay = { ...play, entryId: 'b', trackId: 'two' }

  it('finishes the previous song before reporting the next song', async () => {
    const wait = deferred<void>()
    const send = vi.fn(async (_play: ExternalPlay) => {}).mockReturnValueOnce(wait.promise)
    const reports = externalPlaybackReports(send)
    reports.report(play)
    reports.report(stop)
    reports.report(next)
    expect(send).toHaveBeenCalledOnce()
    wait.resolve()
    await waitFor(() => expect(send.mock.calls.map(([event]) => event)).toEqual([play, stop, next]))
  })

  it('retries an offline stop without sending stale progress or blocking on a removed song', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const send = vi.fn(async (_play: ExternalPlay) => {})
      .mockRejectedValueOnce(new ApiError(0, 'network_error', 'Offline'))
      .mockRejectedValueOnce(new ApiError(404, 'not_found', 'Gone'))
    const reports = externalPlaybackReports(send)
    reports.report(play)
    reports.report(stop)
    reports.report(next)
    expect(send).not.toHaveBeenCalled()
    online.mockReturnValue(true)
    await reports.flush()
    expect(send.mock.calls.map(([event]) => event)).toEqual([stop])
    await reports.flush()
    expect(send.mock.calls.map(([event]) => event)).toEqual([stop, stop, next])
  })
})
