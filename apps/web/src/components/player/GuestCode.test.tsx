import { guestCodeShape } from '@squirmy/client-core/guest-code'
import type { JamInfo } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlayerContext, usePlayer, type PlayerControls, type PlayerState } from '@/player/player-context'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { useOpenJam } from './listen-together'
import { ListenTogetherProvider } from './ListenTogether'
import { NowPlaying } from './NowPlaying'

const HOST = '01900000-0000-7000-8000-0000000000a1'
const jam: JamInfo = {
  id: '01900000-0000-7000-8000-0000000000a3', hostUserId: HOST, startedAt: 0, allowLibraryEdits: true,
  members: [{ userId: HOST, name: 'Alex Kim', joinedAt: 0 }],
}
const TV = ['(width >= 64rem)', '(height >= 40rem)', '(orientation: landscape)', '(width >= 48rem)']

function OpenJam() {
  return <button type="button" onClick={useOpenJam()!}>Open Listen together</button>
}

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
  function Host() {
    const player = usePlayer()
    const [session, setSession] = useState(state.jam)
    useEffect(() => { update = setSession }, [])
    return (
      <PlayerContext value={{ state: { ...player.state, canJam: true, ...state, jam: session }, controls: { ...player.controls, jam: request } }}>
        <ListenTogetherProvider>
          <OpenJam />
          <NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} />
        </ListenTogetherProvider>
      </PlayerContext>
    )
  }
  const view = renderWithApp(<Host />, '/', services)
  return { ...view, api, request, setSession: (next?: JamInfo) => act(() => update(next)) }
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name, hidden: true }))
/** Opens the dialog and turns the code in full screen on or off there. */
async function toggle() {
  press('Open Listen together')
  fireEvent.click(await screen.findByRole('switch', { name: 'Show QR code in full screen' }))
  press('Done')
}
const code = () => screen.queryByRole('img', { name: 'QR code to join as a guest' })
const drawn = () => code()?.querySelector('path')?.getAttribute('d')
const found = () => screen.findByRole('img', { name: 'QR code to join as a guest' })

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  localStorage.removeItem('squirmy.guestCode')
  vi.restoreAllMocks()
})

it('stays off when a session starts, until the host turns it on for that session', async () => {
  const { api, request, setSession } = setup()
  press('Full screen')
  press('Open Listen together')
  const choice = await screen.findByRole('switch', { name: 'Show QR code in full screen' })
  expect(request).toHaveBeenCalledExactlyOnceWith({ action: 'start' })
  expect(choice).not.toBeChecked()
  expect(code()).toBeNull()
  fireEvent.click(choice)
  press('Done')
  expect(await found()).toBeVisible()
  expect(screen.getByText('Scan with your camera')).toBeVisible()
  expect(drawn()).toBe(guestCodeShape('https://music.example.org/jam/token').path)

  // A new link changes the session's id, and the code with it.
  api.sessions.jamLink.mockResolvedValue({ url: 'https://music.example.org/jam/next', qrCodeDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' })
  setSession({ ...jam, id: '01900000-0000-7000-8000-0000000000a4' })
  await waitFor(() => expect(drawn()).toBe(guestCodeShape('https://music.example.org/jam/next').path))

  setSession(undefined)
  expect(code()).toBeNull()
  setSession({ ...jam, id: '01900000-0000-7000-8000-0000000000a5', startedAt: 5 })
  expect(code()).toBeNull()
})

it('stays only in full screen, through a reload, until it is turned off', async () => {
  const first = setup({ jam })
  await toggle()
  expect(code()).toBeNull()
  press('Full screen')
  await found()
  first.unmount()
  vi.restoreAllMocks()

  setup({ jam })
  press('Full screen')
  expect(await found()).toBeVisible()
  await toggle()
  expect(code()).toBeNull()
})

it('offers another try when the link does not load', async () => {
  localStorage.setItem('squirmy.guestCode', '0')
  const { api } = setup({ jam })
  api.sessions.jamLink.mockRejectedValueOnce(new Error('unavailable'))
  press('Full screen')
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the QR code.')
  press('Try again')
  expect(await found()).toBeVisible()
})

it('leaves the choice out of the dialog on a phone', async () => {
  setup({ jam, screen: [] })
  press('Open Listen together')
  expect(await screen.findByRole('dialog', { name: 'Listening together' })).toBeVisible()
  expect(screen.queryByRole('switch', { name: 'Show QR code in full screen' })).toBeNull()
})

it.each([
  ['a small window', { screen: ['(orientation: landscape)'] }],
  ['a portrait screen', { screen: TV.slice(0, 2) }],
  ['a tab that plays separately', { detached: true }],
  ['a server without guest remotes', { canJam: false }],
])('is not shown on %s', async (_name, state) => {
  localStorage.setItem('squirmy.guestCode', '0')
  const { api } = setup({ jam, ...state })
  press('Full screen')
  expect(code()).toBeNull()
  expect(api.sessions.jamLink).not.toHaveBeenCalled()
})
