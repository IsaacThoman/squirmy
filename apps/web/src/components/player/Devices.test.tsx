import type { SessionMoveResult } from '@squirmy/client-core'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { devices, thisDeviceId } from '@/fixtures/server'
import { formatIdle } from '@/lib/format'
import { labelDevice, nowPlayingOutput, type Player, type PlayerControls, type PlayerState } from '@/player/player-context'
import { installBridge } from '@/test/desktop'
import { renderWithApp } from '@/test/render'
import { DeviceList, NowPlayingDevices } from './Devices'
import { PlayerBar } from './PlayerBar'

const song = track('amber')

function player(state: Partial<PlayerState>, moves: { detach?: SessionMoveResult; attach?: SessionMoveResult } = {}) {
  const controls = {
    detach: vi.fn(async () => moves.detach ?? { ok: true }),
    attach: vi.fn(async () => moves.attach ?? { ok: true }),
    transfer: vi.fn(),
    setVolume: vi.fn(),
    tell: vi.fn<PlayerControls['tell']>(),
  }
  const value: PlayerState = {
    current: { track: song, entry: { id: 'e1', trackId: song.id, albumId: null, durationMs: song.durationMs, state: 'ready' } },
    playing: true, waiting: false, blocked: false, volume: 1, volumes: {}, shuffle: false, repeat: 'off', autoplay: false, context: null,
    manual: [], queue: [], history: [], previous: [], autoplayQueue: [], devices, thisDeviceId, activeDeviceId: thisDeviceId, away: null, lyrics: null,
    detached: false, canDetach: true,
    ...state,
  }
  return { player: { state: value, controls: controls as unknown as PlayerControls } satisfies Player, controls }
}

/** What the picker said on the player's status line, as `message / detail`. */
const told = (controls: { tell: ReturnType<typeof vi.fn<PlayerControls['tell']>> }) =>
  controls.tell.mock.calls.map(([line]) => `${[line.message, line.detail].filter(Boolean).join(' / ')} (${line.tone})`)

describe('Now Playing’s Devices button', () => {
  const renderTrigger = (value: Player) => renderWithApp(<NowPlayingDevices player={value} output={nowPlayingOutput(value.state)} />)

  it('leaves local playback unmarked', () => {
    renderTrigger(player({}).player)
    const trigger = screen.getByRole('button', { name: 'Devices' })
    expect(trigger).not.toHaveClass('bg-secondary')
    expect(trigger).not.toHaveAccessibleDescription()
  })

  it.each([
    [{ activeDeviceId: 'phone' }, 'Playing on Alex’s iPhone'],
    [{ activeDeviceId: 'phone', playing: false }, 'Paused on Alex’s iPhone'],
    [{ activeDeviceId: 'gone', away: { id: 'gone', device: null } }, 'Reconnecting to the playing device…'],
    [{ detached: true }, 'Only on this device'],
  ] as const)('marks the destination over the artwork with a fill and a description (%s)', (state, description) => {
    renderTrigger(player(state).player)
    const trigger = screen.getByRole('button', { name: 'Devices' })
    expect(trigger).toHaveClass('bg-secondary', 'max-md:size-11', 'pointer-coarse:size-11')
    expect(trigger).toHaveAccessibleDescription(description)
  })

  it.each([
    [false, /Play separately on this tab/, 'Couldn’t play separately. Try again.'],
    [true, /Rejoin your other devices/, 'Couldn’t rejoin. Try again.'],
    [true, /Bring this queue with me/, 'Couldn’t rejoin. Try again.'],
  ] as const)('announces a refusal inside the modal picker and lets the listener retry %s %s', async (detached, action, message) => {
    const failure = { ok: false, error: 'timeout' } as const
    const { player: value, controls } = player({ detached }, { detach: failure, attach: failure })
    renderTrigger(value)
    const trigger = screen.getByRole('button', { name: 'Devices' })
    await userEvent.click(trigger)
    const picker = within(screen.getByRole('dialog', { name: 'Playback devices' }))
    const button = picker.getByRole('button', { name: action })
    await userEvent.click(button)
    expect(await picker.findByRole('alert')).toHaveTextContent(message)
    expect(told(controls)).toEqual([`${message} (error)`])
    expect(button).toHaveFocus()
    const move = detached ? controls.attach : controls.detach
    move.mockResolvedValueOnce({ ok: true })
    await userEvent.keyboard('{Enter}')
    expect(move).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(screen.queryByRole('dialog', { name: 'Playback devices' })).toBeNull()
  })
})

describe('desktop playback devices', () => {
  afterEach(() => { delete window.squirmyDesktop })

  it('names this computer in the popover and keeps remote device names', async () => {
    installBridge('darwin')
    const local = { ...devices[0]!, kind: 'desktop' as const, name: 'Squirmy on macOS' }
    const remote = devices[3]!
    const { player: value } = player({ devices: [local, remote] })
    expect(labelDevice(value.state, local)).toMatchObject({ name: 'This computer', relation: 'this' })
    expect(labelDevice(value.state, remote)).toMatchObject({ name: remote.name, relation: 'other' })

    renderWithApp(<NowPlayingDevices player={value} output={nowPlayingOutput(value.state)} />)
    await userEvent.click(screen.getByRole('button', { name: 'Devices' }))
    const picker = within(screen.getByRole('dialog', { name: 'Playback devices' }))
    expect(picker.getByText('Listening on').nextSibling).toHaveTextContent('This computer')
    expect(picker.getByRole('slider', { name: 'This computer volume' })).toBeVisible()
    expect(picker.getByRole('button', { name: /Play separately here/ })).toHaveTextContent('Music keeps playing here. Your other devices pause.')
    expect(picker.queryByText(/this (browser|tab)/i)).toBeNull()
  })

  it('describes the separate queue when rejoining from desktop', () => {
    installBridge()
    renderWithApp(<DeviceList player={player({ detached: true, devices: [] }).player} />)
    expect(screen.getByRole('slider', { name: 'This computer volume' })).toBeVisible()
    expect(screen.getByRole('button', { name: /Rejoin your other devices/ })).toHaveTextContent('This queue will be cleared.')
  })
})

describe('devices picker', () => {
  it('offers a destination without claiming something is playing when no output is selected', () => {
    renderWithApp(<DeviceList player={player({ activeDeviceId: null, playing: false }).player} />)
    expect(screen.getByText('None selected')).toBeVisible()
    expect(screen.getByText('Choose a device')).toBeVisible()
    expect(screen.getByRole('button', { name: /This browser/ })).toHaveTextContent('Use for shared playback')
    expect(screen.queryByText('Listening on')).toBeNull()
  })

  it('says the music is paused on the device that holds a paused session, never that it is listened to', () => {
    const other = devices.find(device => device.id !== thisDeviceId && device.canPlay)!
    const { unmount } = renderWithApp(<DeviceList player={player({ activeDeviceId: other.id, playing: false }).player} />)
    expect(screen.getByText('Paused on')).toBeInTheDocument()
    expect(screen.queryByText('Listening on')).toBeNull()
    unmount()
    renderWithApp(<DeviceList player={player({ activeDeviceId: other.id, playing: true }).player} />)
    expect(screen.getByText('Listening on')).toBeInTheDocument()
  })

  it('distinguishes moving a paused session from playing a copy in this tab', () => {
    const device = { ...devices[1]!, name: 'Living room', kind: 'android' as const }
    renderWithApp(<DeviceList player={player({ devices: [devices[0]!, device], activeDeviceId: device.id, playing: false }).player} />)
    expect(screen.getByText('Paused on').nextSibling).toHaveTextContent('Living room')
    expect(screen.getByText('Android app')).toBeVisible()
    expect(screen.getByRole('button', { name: /This browser/ })).toHaveTextContent('Move shared playback here. Music stays paused.')
    expect(screen.getByRole('button', { name: /Play separately/ })).toHaveTextContent('Start with a paused copy of the queue.')
  })

  it('explains what will pause before separating an active tab', () => {
    renderWithApp(<DeviceList player={player({}).player} />)
    expect(screen.getByRole('button', { name: /Play separately/ })).toHaveTextContent('This tab keeps playing. Your other devices pause.')
  })

  it('marks a focused device row with the shared focus ring, not a fill', () => {
    const other = devices.find(device => device.id !== thisDeviceId && device.canPlay)!
    renderWithApp(<DeviceList player={player({ activeDeviceId: other.id }).player} />)
    const row = screen.getByRole('button', { name: /This browser/ })
    expect(row.className).toContain('focus-visible:ring-2')
    expect(row.className).not.toContain('focus-visible:bg-accent')
  })

  it('waits for a playing device that went away instead of offering it, and names it from when it was listed', async () => {
    const desk = { id: 'desk', name: 'Desk Mac', kind: 'desktop' as const, canPlay: true, isActive: true, isCurrent: false, lastSeenAt: Date.now() }
    const { player: value, controls } = player({ activeDeviceId: desk.id, away: { id: desk.id, device: desk } })
    renderWithApp(<DeviceList player={value} />)
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting to Desk Mac…')
    expect(screen.queryByRole('button', { name: /Desk Mac/ })).toBeNull()
    // This tab can still take over.
    await userEvent.click(screen.getByRole('button', { name: /This browser/ }))
    expect(controls.transfer).toHaveBeenCalledWith(thisDeviceId)
  })

  it('says it waits for the playing device when this tab never saw it listed', () => {
    renderWithApp(<DeviceList player={player({ activeDeviceId: 'gone', away: { id: 'gone', device: null } }).player} />)
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting to the playing device…')
  })

  it('lists a detached device apart, with what it plays, and never as a place to move playback to', async () => {
    renderWithApp(<DeviceList player={player({}).player} />)
    expect(screen.queryByRole('button', { name: /Kitchen/ })).toBeNull()
    expect(screen.getByText('Playing separately')).toBeInTheDocument()
    const kitchen = screen.getByText('Kitchen').closest('li')!
    expect(await within(kitchen).findByText('Night Swimming · Paused')).toBeInTheDocument()
  })

  it('plays separately at once, and says the other devices are paused', async () => {
    const { player: value, controls } = player({})
    renderWithApp(<DeviceList player={value} />)
    await userEvent.click(screen.getByRole('button', { name: /Play separately on this tab/ }))
    expect(controls.detach).toHaveBeenCalled()
    expect(told(controls)).toEqual(['Playing only on this device / Your other devices are paused where they were. (info)'])
  })

  it('says how long a quiet device has been idle, so two of the same name can be told apart', () => {
    const now = Date.UTC(2026, 10, 22, 12)
    const desk = { id: 'desk', name: 'Chrome on macOS', kind: 'web' as const, canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() }
    expect(formatIdle(now - 3 * 3_600_000, now)).toBe(' · Active 3 hours ago')
    expect(formatIdle(now - 60_000, now)).toBe('')
    const old = { ...desk, id: 'old', lastSeenAt: Date.now() - 2 * 86_400_000 }
    renderWithApp(<DeviceList player={player({ devices: [...devices, { ...desk, lastSeenAt: Date.now() }, old] }).player} />)
    const rows = screen.getAllByRole('button', { name: /Chrome on macOS/ }).map(row => row.textContent)
    expect(rows).toEqual(['Chrome on macOSWeb browser', 'Chrome on macOSWeb browser · Active 2 days ago'])
  })

  it('lists an iPad as one, not as an iPhone', () => {
    const tablet = { id: 'tablet', name: 'Studio iPad', kind: 'ipad' as const, canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() }
    renderWithApp(<DeviceList player={player({ devices: [...devices, tablet] }).player} />)
    expect(screen.getByRole('button', { name: /Studio iPad/ })).toHaveTextContent('Studio iPadiPad app')
  })

  it('lists an Apple Watch as one', () => {
    const watch = { id: 'wrist', name: 'Wren’s Apple Watch', kind: 'watch' as const, canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() }
    renderWithApp(<DeviceList player={player({ devices: [...devices, watch] }).player} />)
    expect(screen.getByRole('button', { name: /Wren’s Apple Watch/ })).toHaveTextContent('Wren’s Apple WatchApple Watch')
  })

  it('lists the other tabs of this browser once, as "Another tab", and never shows a tab number', () => {
    const browser = '0b6f3c1e-8f2a-4c1d-9e7b-2a5d6c7e8f90'
    const tab = (slot: number, extra = {}) => ({ id: slot === 1 ? browser : `${browser}-${slot}`, name: 'Chrome on macOS', kind: 'web' as const, canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now(), ...extra })
    const tabs = [tab(1, { isActive: true }), tab(2), tab(3)]
    renderWithApp(<DeviceList player={player({ devices: [...tabs, devices[1]!], thisDeviceId: `${browser}-2`, activeDeviceId: browser }).player} />)
    expect(screen.getByText('Listening on').nextSibling).toHaveTextContent('Another tab')
    expect(screen.getByRole('button', { name: /This browser/ })).toHaveTextContent('Move shared playback here')
    expect(screen.queryByText('Chrome on macOS')).toBeNull()
  })

  it('marks the device button when another tab is playing', () => {
    const browser = '0b6f3c1e-8f2a-4c1d-9e7b-2a5d6c7e8f90'
    const tabs = [{ id: browser, name: 'Chrome on macOS', kind: 'web' as const, canPlay: true, isActive: true, isCurrent: false, lastSeenAt: Date.now() }, { id: `${browser}-2`, name: 'Chrome on macOS', kind: 'web' as const, canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() }]
    const value = player({ devices: tabs, thisDeviceId: `${browser}-2`, activeDeviceId: browser }).player
    renderWithApp(<PlayerBar player={value} liked={false} onToggleLike={() => {}} queueOpen={false} onToggleQueue={() => {}} lyricsOpen={false} onToggleLyrics={() => {}} onOpenNowPlaying={() => {}} />)
    expect(screen.queryByText('Playing in another tab')).toBeNull()
    expect(screen.getByRole('button', { name: 'Devices' })).toHaveClass('text-primary')
  })

  it('hides detaching where it cannot work', () => {
    renderWithApp(<DeviceList player={player({ canDetach: false }).player} />)
    expect(screen.queryByRole('button', { name: /Play separately/ })).toBeNull()
  })

  it.each([
    ['offline', 'Can’t do that while offline.'],
    ['too_many_detached', 'Eight devices are already playing separately. Re-attach one first.'],
    ['timeout', 'Couldn’t play separately. Try again.'],
    ['cannot_play', 'Couldn’t play separately.'],
  ])('says why it could not detach (%s), and changes nothing', async (error, message) => {
    const { player: value, controls } = player({}, { detach: { ok: false, error } })
    renderWithApp(<DeviceList player={value} />)
    await userEvent.click(screen.getByRole('button', { name: /Play separately on this tab/ }))
    expect(told(controls)).toEqual([`${message} (error)`])
  })

  describe('while this tab plays separately', () => {
    it('shows the ways back, and tells what stopped on rejoining', async () => {
      const { player: value, controls } = player({ detached: true })
      renderWithApp(<DeviceList player={value} />)
      expect(screen.getByText('Playing only on this device')).toBeInTheDocument()
      expect(screen.queryByText('Play on another device')).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'Rejoin your other devices This tab’s queue will be cleared.' }))
      expect(controls.attach).toHaveBeenCalledWith(undefined)
      expect(told(controls)).toEqual(['Rejoined your other devices / Stopped “Amber”. (info)'])
    })

    it('brings its queue along', async () => {
      const { player: value, controls } = player({ detached: true })
      renderWithApp(<DeviceList player={value} />)
      await userEvent.click(screen.getByRole('button', { name: /Bring this queue with me/ }))
      expect(controls.attach).toHaveBeenCalledWith({ bringQueue: true })
    })

    it('can bring songs queued by hand even before anything is playing', async () => {
      const queued = player({}).player.state.current!
      const { player: value, controls } = player({ detached: true, current: null, playing: false, manual: [queued] })
      renderWithApp(<DeviceList player={value} />)
      expect(screen.getByRole('button', { name: /Rejoin your other devices/ })).toHaveTextContent('This tab’s queue will be cleared.')
      await userEvent.click(screen.getByRole('button', { name: /Bring this queue with me.*replace the one on your other devices/ }))
      expect(controls.attach).toHaveBeenCalledWith({ bringQueue: true })
    })

    it('offers no queue to bring when there is nothing in it', () => {
      renderWithApp(<DeviceList player={player({ detached: true, current: null, queue: [] }).player} />)
      expect(screen.queryByRole('button', { name: /Bring this queue/ })).toBeNull()
      expect(screen.getByRole('button', { name: 'Rejoin your other devices' })).toBeInTheDocument()
    })

    it('says “Couldn’t rejoin” when it cannot', async () => {
      const { player: value, controls } = player({ detached: true }, { attach: { ok: false, error: 'disconnected' } })
      renderWithApp(<DeviceList player={value} />)
      await userEvent.click(screen.getByRole('button', { name: /Rejoin your other devices/ }))
      expect(told(controls)).toEqual(['Couldn’t rejoin. Try again. (error)'])
    })

    it('marks the device button while detached and opens rejoin controls', async () => {
      const { player: value } = player({ detached: true })
      renderWithApp(<PlayerBar player={value} liked={false} onToggleLike={() => {}} queueOpen={false} onToggleQueue={() => {}} lyricsOpen={false} onToggleLyrics={() => {}} onOpenNowPlaying={() => {}} />)
      expect(screen.queryByText('Only on this device')).toBeNull()
      const trigger = screen.getByRole('button', { name: 'Devices' })
      expect(trigger).toHaveClass('text-primary')
      await userEvent.click(trigger)
      expect(await screen.findByRole('button', { name: /Rejoin your other devices/ })).toBeInTheDocument()
    })
  })
})

describe('the status line, where the picker says what happened', () => {
  it('shows a device error under the song in the player bar, and nothing floats over the page', async () => {
    const { player: value } = player({}, { detach: { ok: false, error: 'offline' } })
    let status: Player['state']['status'] = null
    // The bar reads the status the provider keeps; this stands in for it.
    value.controls.tell = line => { status = { ...line, key: 'action' } }
    const view = renderWithApp(<DeviceList player={value} />)
    await userEvent.click(screen.getByRole('button', { name: /Play separately on this tab/ }))
    view.unmount()
    renderWithApp(<PlayerBar player={{ ...value, state: { ...value.state, status } }} liked={false} onToggleLike={() => {}} queueOpen={false} onToggleQueue={() => {}} lyricsOpen={false} onToggleLyrics={() => {}} onOpenNowPlaying={() => {}} />)
    const line = screen.getAllByRole('status').find(region => region.textContent?.includes('Can’t do that while offline.'))
    expect(line).toBeDefined()
    expect(line!.querySelector('[data-tone="error"]')).not.toBeNull()
  })
})
