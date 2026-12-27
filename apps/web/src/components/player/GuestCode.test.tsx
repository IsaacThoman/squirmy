import { guestCodeShape } from '@squirmy/client-core/guest-code'
import type { JamInfo } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlayerContext, usePlayer, type PlayerControls, type PlayerState } from '@/player/player-context'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { NowPlaying } from './NowPlaying'

const HOST = '01900000-0000-7000-8000-0000000000a1'
const jam: JamInfo = {
  id: '01900000-0000-7000-8000-0000000000a3', hostUserId: HOST, startedAt: 0, allowLibraryEdits: true,
  members: [{ userId: HOST, name: 'Alex Kim', joinedAt: 0 }],
}
const TV = ['(width >= 64rem)', '(height >= 40rem)', '(orientation: landscape)']

function setup({ screen: matches = TV, ...state }: Partial<PlayerState> & { screen?: string[] } = {}) {
  const media = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ ...media(query), matches: matches.includes(query) }))
  const { services, api } = fakeServices()
  api.sessions.jamLink.mockImplementation(async () => ({ url: 'https://music.example.org/jam/token', qrCodeDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }))
  let update: (value?: JamInfo) => void
  const request = vi.fn<PlayerControls['jam']>(async () => {
    update(jam)
    return { ok: true, jam }
  })
  const tell = vi.fn<PlayerControls['tell']>()
  function Host() {
    const player = usePlayer()
    const [session, setSession] = useState(state.jam)
    update = setSession
    return (
      <PlayerContext value={{ state: { ...player.state, canJam: true, ...state, jam: session }, controls: { ...player.controls, jam: request, tell } }}>
        <NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} />
      </PlayerContext>
    )
  }
  const view = renderWithApp(<Host />, '/', services)
  return { ...view, api, request, tell, setSession: (next?: JamInfo) => act(() => update(next)) }
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const code = () => screen.queryByRole('img', { name: 'QR code to join as a guest' })
const drawn = () => code()?.querySelector('path')?.getAttribute('d')
const found = () => screen.findByRole('img', { name: 'QR code to join as a guest' })

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  localStorage.removeItem('squirmy.visualizer.guestCode')
  vi.restoreAllMocks()
})

it('starts a session from full screen and keeps its code up until it is hidden or the session ends', async () => {
  const { request, setSession } = setup()
  expect(screen.queryByRole('button', { name: 'Listen together' })).toBeNull()
  press('Full screen')
  press('Listen together')
  expect(await found()).toBeVisible()
  expect(screen.getByText('Scan with your camera')).toBeVisible()
  expect(drawn()).toBe(guestCodeShape('https://music.example.org/jam/token').path)
  expect(request).toHaveBeenCalledExactlyOnceWith({ action: 'start' })

  press('Hide guest QR code')
  expect(code()).toBeNull()
  press('Show guest QR code')
  expect(await found()).toBeVisible()
  // Hiding and showing the code never touches the session.
  expect(request).toHaveBeenCalledTimes(1)

  setSession(undefined)
  expect(code()).toBeNull()
  expect(screen.getByRole('button', { name: 'Listen together' })).toBeVisible()
})

it('asks for the link only while the code is up, and remembers the choice for the next visit', async () => {
  const first = setup({ jam })
  press('Full screen')
  expect(code()).toBeNull()
  expect(first.api.sessions.jamLink).not.toHaveBeenCalled()
  press('Show guest QR code')
  await found()
  press('Exit full screen')
  expect(code()).toBeNull()
  first.unmount()
  vi.restoreAllMocks()

  setup({ jam })
  expect(code()).toBeNull()
  press('Full screen')
  expect(await found()).toBeVisible()
})

it('replaces the code when the link changes', async () => {
  const { api, setSession } = setup({ jam })
  press('Full screen')
  press('Show guest QR code')
  await found()
  api.sessions.jamLink.mockResolvedValue({ url: 'https://music.example.org/jam/next', qrCodeDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' })
  setSession({ ...jam, id: '01900000-0000-7000-8000-0000000000a4' })
  await waitFor(() => expect(drawn()).toBe(guestCodeShape('https://music.example.org/jam/next').path))
})

it('says why a session did not start, and leaves the code off', async () => {
  const { request, tell } = setup()
  request.mockResolvedValue({ ok: false, error: 'offline' })
  press('Full screen')
  press('Listen together')
  await waitFor(() => expect(tell).toHaveBeenCalledExactlyOnceWith({ message: 'Can’t do that while offline.', tone: 'error' }))
  expect(localStorage.getItem('squirmy.visualizer.guestCode')).toBeNull()
})

it('offers another try when the link does not load', async () => {
  const { api } = setup({ jam })
  api.sessions.jamLink.mockRejectedValueOnce(new Error('unavailable'))
  press('Full screen')
  press('Show guest QR code')
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the QR code.')
  press('Try again')
  expect(await found()).toBeVisible()
})

it.each([
  ['a small window', { screen: ['(orientation: landscape)'] }],
  ['a portrait screen', { screen: TV.slice(0, 2) }],
  ['a tab that plays separately', { detached: true }],
  ['a server without guest remotes', { canJam: false }],
])('is not offered on %s', async (_name, state) => {
  localStorage.setItem('squirmy.visualizer.guestCode', 'on')
  const { api } = setup({ jam, ...state })
  press('Full screen')
  expect(screen.queryByRole('button', { name: /guest QR code|Listen together/ })).toBeNull()
  expect(code()).toBeNull()
  expect(api.sessions.jamLink).not.toHaveBeenCalled()
})
