import { queryKeys } from '@squirmy/contracts/runtime'
import type { JamInfo } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { devices, thisDeviceId } from '@/fixtures/server'
import { PlayerContext, type Player, type PlayerControls, type PlayerState } from '@/player/player-context'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { DeviceList } from './Devices'
import { ListenTogetherProvider } from './ListenTogether'
import { PlayerBar } from './PlayerBar'

const song = track('amber')
const HOST = '01900000-0000-7000-8000-0000000000a1'
const GUEST = '01900000-0000-7000-8000-0000000000a2'
const jam: JamInfo = {
  id: '01900000-0000-7000-8000-0000000000a3', hostUserId: HOST, startedAt: 0, allowLibraryEdits: true,
  members: [{ userId: HOST, name: 'Alex Kim', joinedAt: 0 }, { userId: GUEST, name: 'Robin', joinedAt: 1 }],
}
const link = { url: 'https://music.example.org/jam/token', qrCodeDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }

function setup(state: Partial<PlayerState>) {
  const controls = {
    jam: vi.fn<PlayerControls['jam']>(async () => ({ ok: true, jam: null })),
    transfer: vi.fn(),
    setVolume: vi.fn(),
    tell: vi.fn(),
  }
  const value: PlayerState = {
    current: { track: song, entry: { id: 'e1', trackId: song.id, albumId: null, durationMs: song.durationMs, state: 'ready' } },
    playing: true, waiting: false, blocked: false, volume: 1, volumes: {}, shuffle: false, repeat: 'off', autoplay: false, context: null,
    manual: [], queue: [], history: [], previous: [], autoplayQueue: [], devices, thisDeviceId, activeDeviceId: thisDeviceId, away: null, lyrics: null,
    detached: false, canDetach: true, canJam: true,
    ...state,
  }
  const player = { state: value, controls: controls as unknown as PlayerControls } satisfies Player
  return { player, controls }
}

function renderPicker(state: Partial<PlayerState> = {}) {
  const { player, controls } = setup(state)
  const { services, api } = fakeServices()
  api.sessions.jamLink.mockResolvedValue(link)
  let update: (value?: JamInfo) => void
  function Host() {
    const [session, setSession] = useState(state.jam)
    update = setSession
    const value = { ...player, state: { ...player.state, jam: session } }
    return <PlayerContext value={value}><ListenTogetherProvider><DeviceList player={value} /></ListenTogetherProvider></PlayerContext>
  }
  const view = renderWithApp(<Host />, '/', services)
  return { ...view, controls, api, setSession: (next?: JamInfo) => act(() => update(next)) }
}

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))
const field = () => screen.findByRole('textbox', { name: 'Guest link' })

afterEach(() => {
  Reflect.deleteProperty(navigator, 'share')
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(document, 'execCommand')
})

describe('listen together', () => {
  it('only appears once connected to the shared session', () => {
    for (const state of [{ canJam: false }, { detached: true }]) {
      const { unmount } = renderPicker(state)
      expect(screen.queryByRole('button', { name: /Listen together/ })).toBeNull()
      unmount()
    }
    renderPicker()
    expect(screen.getByRole('button', { name: /Listen together/ })).toBeInTheDocument()
  })

  it('starts in one click, then shows the scannable code and copies the server’s link', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { controls, api, setSession, queryClient } = renderPicker()
    controls.jam.mockResolvedValue({ ok: true, jam })
    await click(/Listen together/)
    expect(controls.jam).toHaveBeenCalledExactlyOnceWith({ action: 'start' })
    expect(screen.getByRole('status', { name: 'Starting session' })).toBeInTheDocument()
    expect(api.sessions.jamLink).not.toHaveBeenCalled()
    setSession(jam)
    expect(await field()).toHaveValue(link.url)
    expect(screen.getByRole('img', { name: 'Scan to control playback' })).toHaveAttribute('src', link.qrCodeDataUrl)
    expect(screen.queryByRole('button', { name: /Invite/ })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByText(/without signing in/)).toBeInTheDocument()
    await click('Copy link')
    expect(writeText).toHaveBeenCalledWith(link.url)
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    await click('Done')
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.jamLink(jam.id))).toBeUndefined())
    expect(controls.jam).toHaveBeenCalledTimes(1)
  })

  it('lets the host make the library view-only before sharing and restore editing without changing the guest link', async () => {
    const waiting = { ...jam, members: [jam.members[0]!] }
    const { controls, api, setSession } = renderPicker({ jam: waiting })
    await click(/Listening together/)
    await field()
    const toggle = screen.getByRole('switch', { name: 'Allow guests to edit library' })
    expect(toggle).toBeChecked()
    expect(screen.getByText(/including private playlists.*stay after the session ends/)).toBeVisible()
    const viewOnly = { ...waiting, allowLibraryEdits: false }
    let reply!: () => void
    controls.jam.mockReturnValueOnce(new Promise(resolve => { reply = () => resolve({ ok: true, jam: viewOnly }) }))
    await userEvent.click(toggle)
    expect(controls.jam).toHaveBeenCalledExactlyOnceWith({ action: 'setLibraryEdits', allowed: false })
    expect(toggle).toBeDisabled()
    setSession(viewOnly)
    await act(async () => reply())
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(toggle).not.toBeChecked()
    expect(screen.getByText(/still browse your library, including private playlists, edit the queue and control playback/)).toBeVisible()

    setSession({ ...jam, allowLibraryEdits: false })
    await userEvent.click(toggle)
    expect(controls.jam).toHaveBeenLastCalledWith({ action: 'setLibraryEdits', allowed: true })
    setSession(jam)
    expect(toggle).toBeChecked()
    expect(screen.getByText('Robin')).toBeVisible()
    expect(api.sessions.jamLink).toHaveBeenCalledTimes(1)
    expect(await field()).toHaveValue(link.url)
  })

  it('keeps the confirmed permission when a change fails and hides the switch for older servers', async () => {
    const { controls, setSession } = renderPicker({ jam })
    await click(/Listening together/)
    await field()
    const toggle = screen.getByRole('switch')
    controls.jam.mockResolvedValueOnce({ ok: false, error: 'timeout' })
    await userEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('The server didn’t answer')
    expect(toggle).toBeChecked()
    expect(toggle).toBeEnabled()
    setSession({ ...jam, allowLibraryEdits: false })
    expect(toggle).not.toBeChecked()
    expect(screen.queryByRole('alert')).toBeNull()
    setSession({ ...jam, allowLibraryEdits: undefined })
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await field()).toHaveValue(link.url)
  })

  it('copies from a selected field on HTTP and offers manual copy if the browser refuses', async () => {
    const copy = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: copy })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    renderPicker({ jam })
    await click(/Listening together/)
    const box = await field() as HTMLInputElement
    await click('Copy link')
    expect(copy).toHaveBeenCalledWith('copy')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()
    await click('Copied')
    expect(screen.getByRole('status')).toHaveTextContent('Text selected')
    expect(box).toHaveFocus()
    expect(box.selectionStart).toBe(0)
    expect(box.selectionEnd).toBe(link.url.length)
  })

  it('shares exactly the guest URL when native sharing is available', async () => {
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    renderPicker({ jam })
    await click(/Listening together/)
    await field()
    await click('Share')
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: link.url }))
  })

  it('keeps the link available when a browser blocks QR codes and native sharing fails', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn().mockRejectedValue(new Error('unavailable')) })
    renderPicker({ jam })
    await click(/Listening together/)
    fireEvent.error(await screen.findByRole('img', { name: 'Scan to control playback' }))
    expect(screen.getByText(/Couldn’t display the QR code/)).toBeInTheDocument()
    await click('Share')
    expect(await screen.findByText(/Couldn’t share/)).toBeInTheDocument()
    expect(await field()).toHaveValue(link.url)
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeEnabled()
  })

  it('updates the guest list in place, replaces the QR and link on rotation, and dismisses on a remote end', async () => {
    const { controls, api, setSession } = renderPicker({ jam })
    await click(/Listening together/)
    expect(await field()).toHaveValue(link.url)
    expect(controls.jam).not.toHaveBeenCalled()
    const named = { ...jam, members: [jam.members[0]!, { ...jam.members[1]!, name: 'River' }] }
    setSession(named)
    expect(screen.getByText('River')).toBeInTheDocument()
    expect(screen.queryByText('Robin')).toBeNull()
    expect(api.sessions.jamLink).toHaveBeenCalledTimes(1)
    await click('New link')
    expect(screen.getByText(/Current guests stay connected/)).toBeInTheDocument()
    await click('Create new link')
    expect(controls.jam).toHaveBeenCalledWith({ action: 'rotate' })
    const fresh = { url: link.url + '2', qrCodeDataUrl: link.qrCodeDataUrl + '2' }
    api.sessions.jamLink.mockResolvedValue(fresh)
    setSession({ ...named, id: '01900000-0000-7000-8000-0000000000a4' })
    expect(await field()).toHaveValue(fresh.url)
    expect(screen.getByRole('img')).toHaveAttribute('src', fresh.qrCodeDataUrl)
    setSession(undefined)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(controls.jam).toHaveBeenCalledTimes(1)
  })

  it('confirms removing a guest by id and ending the session', async () => {
    const { controls, setSession } = renderPicker({ jam })
    await click(/Listening together/)
    await field()
    expect(screen.getByText('Alex Kim')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove Alex Kim' })).toBeNull()
    await click('Remove Robin')
    expect(screen.getByText(/QR code will change/)).toBeInTheDocument()
    await click('Remove')
    expect(controls.jam).toHaveBeenCalledWith({ action: 'remove', userId: GUEST })
    setSession({ ...jam, members: [jam.members[0]!] })
    expect(screen.getByText('Waiting for guests')).toBeInTheDocument()
    await click('End session')
    const dialog = await screen.findByRole('dialog', { name: 'End this session?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'End session' }))
    expect(controls.jam).toHaveBeenCalledWith({ action: 'end' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('lets the host retry a refused start and a failed QR request separately', async () => {
    const { controls, api, setSession } = renderPicker()
    controls.jam.mockResolvedValueOnce({ ok: false, error: 'offline' }).mockResolvedValueOnce({ ok: true, jam })
    api.sessions.jamLink.mockRejectedValueOnce(new Error('network'))
    await click(/Listen together/)
    expect(await screen.findByRole('alert')).toHaveTextContent('offline')
    await click('Try again')
    setSession(jam)
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the link')
    await click('Try again')
    expect(await field()).toHaveValue(link.url)
    expect(controls.jam).toHaveBeenCalledTimes(2)
    expect(api.sessions.jamLink).toHaveBeenCalledTimes(2)
  })

  it('keeps playback available and opens the host controls from the player bar', async () => {
    const { player, controls } = setup({ jam })
    renderWithApp(<PlayerContext value={player}><ListenTogetherProvider><PlayerBar player={player} liked={false} onToggleLike={() => {}} queueOpen={false} onToggleQueue={() => {}} lyricsOpen={false} onToggleLyrics={() => {}} onOpenNowPlaying={() => {}} /></ListenTogetherProvider></PlayerContext>)
    expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
    await click('Listening together with 1 guest')
    expect(await field()).toBeInTheDocument()
    expect(controls.jam).not.toHaveBeenCalled()
  })
})
