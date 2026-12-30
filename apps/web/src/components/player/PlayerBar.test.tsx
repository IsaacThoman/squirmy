import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Profiler, useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { devices, thisDeviceId } from '@/fixtures/server'
import { PlaybackVisibilityContext, PositionClock, PositionContext, type Player, type PlayerControls, type PlayerState } from '@/player/player-context'
import { LOADING_SPINNER_DELAY_MS, STILL_LOADING_MS } from '@/player/use-still-loading'
import { FetchStatusStore } from '@/player/fetch-status'
import { OnDemandContext } from '@/player/on-demand-context'
import { renderWithApp } from '@/test/render'
import { MiniPlayer, PlayerBar } from './PlayerBar'
import { SeekBar, VolumeControl } from './Transport'

const song = track('night-swimming-demo')

function player(state: 'preparing' | 'ready', entryId = 'entry-1', current = song, overrides: Partial<PlayerState> = {}): Player {
  const value: PlayerState = {
    current: { track: current, entry: { id: entryId, trackId: current.id, albumId: current.album?.id ?? null, durationMs: current.durationMs, state } },
    playing: true, waiting: state === 'preparing', blocked: false, volume: 1, volumes: {}, shuffle: false, repeat: 'off', autoplay: false, context: null,
    manual: [], queue: [], history: [], previous: [], autoplayQueue: [], devices, thisDeviceId, activeDeviceId: thisDeviceId, away: null, lyrics: null, detached: false, canDetach: false,
    ...overrides,
  }
  // One mock per control, so a test can ask what was called.
  const mocks = new Map<PropertyKey, ReturnType<typeof vi.fn>>()
  const controls = new Proxy({}, { get: (_, key) => mocks.get(key) ?? mocks.set(key, vi.fn()).get(key) }) as PlayerControls
  return { state: value, controls }
}

const bar = (value: Player) => (
  <PlayerBar player={value} liked={false} onToggleLike={() => {}} queueOpen={false} onToggleQueue={() => {}} lyricsOpen={false} onToggleLyrics={() => {}} onOpenNowPlaying={() => {}} />
)

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => vi.useRealTimers())

describe('PlayerBar', () => {
  it('links each of the song\'s artists to its own page', () => {
    const lead = song.artists[0]!
    const guest = { id: '01a20236-8dd0-77ed-9c01-ab24582bf8cf', name: 'Guest Artist' }
    renderWithApp(bar(player('ready', 'entry-credits', { ...song, artistCredit: `${lead.name} feat. ${guest.name}`, artists: [lead, guest] })))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).getByRole('link', { name: lead.name })).toHaveAttribute('href', `/artist/${lead.id}`)
    expect(within(region).getByRole('link', { name: guest.name })).toHaveAttribute('href', `/artist/${guest.id}`)
  })
})

describe('PlayerBar menus and the pop-out player', () => {
  afterEach(() => vi.restoreAllMocks())

  it('opens the song’s menu from a right-click on what shows it', async () => {
    renderWithApp(bar(player('ready', 'entry-menu')))
    fireEvent.contextMenu(within(screen.getByRole('region', { name: 'Player' })).getByRole('button', { name: 'Open Now Playing' }))
    expect(await screen.findByRole('menuitem', { name: 'Similar songs' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Go to album' })).toBeInTheDocument()
  })

  it('offers to pop the player out where the browser can, beside the volume or under More', async () => {
    const onTogglePopOut = vi.fn()
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
    const { unmount } = renderWithApp(<PlayerBar player={player('ready', 'entry-pip')} liked={false} onToggleLike={() => {}} queueOpen={false} onToggleQueue={() => {}} lyricsOpen={false} onToggleLyrics={() => {}} onOpenNowPlaying={() => {}} onTogglePopOut={onTogglePopOut} />)
    await userEvent.click(screen.getByRole('button', { name: 'Pop out player' }))
    expect(onTogglePopOut).toHaveBeenCalledOnce()
    unmount()
    width.mockReturnValue(1000)
    renderWithApp(<PlayerBar player={player('ready', 'entry-pip-narrow')} liked={false} onToggleLike={() => {}} queueOpen={false} onToggleQueue={() => {}} lyricsOpen={false} onToggleLyrics={() => {}} onOpenNowPlaying={() => {}} onTogglePopOut={onTogglePopOut} />)
    expect(screen.queryByRole('button', { name: 'Pop out player' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'More player controls' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Pop out player' }))
    expect(onTogglePopOut).toHaveBeenCalledTimes(2)
  })

  it('has no pop-out button where the browser cannot', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
    renderWithApp(bar(player('ready', 'entry-no-pip')))
    expect(screen.queryByRole('button', { name: 'Pop out player' })).toBeNull()
  })
})

describe('PlayerBar at the widths a desktop and a tablet give it', () => {
  /** Lays the bar out `width` px wide: jsdom lays nothing out. */
  const at = (width: number) => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
  afterEach(() => vi.restoreAllMocks())

  it('shows the whole credit on hover where it is cut short', () => {
    const credit = `${song.artistCredit} feat. Somebody With A Long Name`
    renderWithApp(bar(player('ready', 'entry-long', { ...song, artistCredit: credit })))
    expect(screen.getByRole('region', { name: 'Player' }).querySelector('[data-credit]')).toHaveAttribute('title', credit)
  })

  it('keeps the volume and Now Playing in the bar where they fit, with no More button', () => {
    at(1200)
    renderWithApp(bar(player('ready', 'entry-wide')))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).getByRole('slider', { name: 'Volume' })).toBeInTheDocument()
    expect(within(region).getByRole('button', { name: 'Now Playing' })).toBeInTheDocument()
    expect(within(region).queryByRole('button', { name: 'More player controls' })).toBeNull()
  })

  it('puts the controls a narrower bar has no room for behind More player controls', async () => {
    at(900)
    const value = player('ready', 'entry-narrow')
    renderWithApp(bar(value))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).queryByRole('slider', { name: 'Volume' })).toBeNull()
    await userEvent.click(within(region).getByRole('button', { name: 'More player controls' }))
    const more = await screen.findByRole('dialog', { name: 'More player controls' })
    expect(within(more).getByRole('slider', { name: 'Volume' })).toBeInTheDocument()
    expect(within(more).queryByRole('button', { name: 'Now Playing' })).toBeNull()
  })

  it('stacks the transport under the song on a tablet, so the title and credit keep their room', async () => {
    at(504)
    renderWithApp(bar(player('ready', 'entry-tablet')))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(region.querySelector('[data-layout]')).toHaveAttribute('data-layout', 'stacked')
    // With the room a row of its own gives, lyrics stay in the bar; Now Playing joins the volume behind More.
    expect(within(region).getByRole('button', { name: 'Lyrics' })).toBeInTheDocument()
    await userEvent.click(within(region).getByRole('button', { name: 'More player controls' }))
    expect(within(await screen.findByRole('dialog', { name: 'More player controls' })).getByRole('button', { name: 'Now Playing' })).toBeInTheDocument()
  })
})

describe('PlayerBar on a phone on its side', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps the song clear of the touch controls with a sidebar open on a short tablet', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(580)
    vi.stubGlobal('matchMedia', (media: string) => ({
      media, matches: media.includes('orientation: landscape') || media.includes('pointer: coarse'),
      addEventListener: () => {}, removeEventListener: () => {},
    }))
    const value = player('ready', 'entry-touch', song, { canSetRate: true, rate: 1.25 })
    renderWithApp(bar(value))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(region.querySelector('[data-layout]')).toHaveAttribute('data-layout', 'row')
    expect(within(region).getByRole('button', { name: 'Queue' })).toBeVisible()
    expect(within(region).getByRole('button', { name: 'Devices' })).toBeVisible()
    expect(within(region).queryByRole('button', { name: 'Lyrics' })).toBeNull()
    await userEvent.click(within(region).getByRole('button', { name: 'More player controls' }))
    const more = within(await screen.findByRole('dialog', { name: 'More player controls' }))
    expect(more.getByRole('button', { name: 'Lyrics' })).toBeVisible()
    expect(more.getByRole('button', { name: 'Playback speed, 1.25×' })).toBeVisible()
    expect(more.getByRole('button', { name: 'Save to library' })).toBeVisible()
    await userEvent.click(more.getByRole('button', { name: 'Shuffle', pressed: false }))
    await userEvent.click(more.getByRole('button', { name: 'Repeat', pressed: false }))
    expect(value.controls.setShuffle).toHaveBeenCalledWith(true)
    expect(value.controls.cycleRepeat).toHaveBeenCalledOnce()
  })

  it('keeps one row, with the lyrics and the heart behind More so the title keeps some room', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(486)
    vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: media.includes('orientation: landscape'), addEventListener: () => {}, removeEventListener: () => {} }))
    const value = player('ready', 'entry-landscape')
    renderWithApp(bar(value))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(region.querySelector('[data-layout]')).toHaveAttribute('data-layout', 'row')
    expect(within(region).queryByRole('button', { name: `Save ${song.title} to library` })).toBeNull()
    await userEvent.click(within(region).getByRole('button', { name: 'More player controls' }))
    const more = await screen.findByRole('dialog', { name: 'More player controls' })
    expect(within(more).getByRole('button', { name: 'Lyrics' })).toBeInTheDocument()
    await userEvent.click(within(more).getByRole('button', { name: 'Save to library' }))
  })
})

describe('MiniPlayer with nothing loaded', () => {
  it('still offers the devices, so where the first song plays can be chosen', () => {
    renderWithApp(<MiniPlayer liked={false} onToggleLike={() => {}} player={player('ready', 'entry-none', song, { current: null })} onOpenNowPlaying={() => {}} />)
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).getByText('Nothing playing')).toBeInTheDocument()
    expect(within(region).getByRole('button', { name: 'Devices' })).toBeInTheDocument()
  })
})

describe('the player\'s status line', () => {
  it('says what happened to playback under the song, in a polite live region', () => {
    renderWithApp(bar(player('ready', 'entry-status', song, { status: { message: 'Skipped “Intro” — not available', tone: 'info', key: 'notice' } })))
    const region = screen.getByRole('region', { name: 'Player' })
    const line = within(region).getByText('Skipped “Intro” — not available')
    expect(line.closest('[role="status"]')).not.toBeNull()
  })
})

describe('PlayerBar while the music is on its way', () => {
  it('waits six seconds before spinning the play button and keeps the artist under the title', () => {
    renderWithApp(bar(player('preparing')))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).queryByRole('status', { name: 'Loading' })).toBeNull()
    expect(within(region).getByRole('link', { name: song.artistCredit })).toBeInTheDocument()
    expect(region.textContent).not.toMatch(/preparing|loading/i)
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(within(region).queryByRole('status', { name: 'Loading' })).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(within(within(region).getByRole('button', { name: 'Pause' })).getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(within(region).getByRole('link', { name: song.artistCredit })).toBeInTheDocument()
  })

  it('says “Still loading…” after eight seconds, and nothing before', () => {
    renderWithApp(bar(player('preparing', 'entry-slow')))
    const region = screen.getByRole('region', { name: 'Player' })
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS - 100) })
    expect(within(region).queryByText('Still loading…')).toBeNull()
    act(() => { vi.advanceTimersByTime(200) })
    expect(within(region).getByText('Still loading…')).toBeInTheDocument()
    expect(within(region).queryByRole('link', { name: song.artistCredit })).toBeNull()
  })

  it('says how far the server is with a song it fetches that takes long', () => {
    const fetches = new FetchStatusStore()
    const update = (status: string) => act(() => fetches.update({ type: 'acquisition.updated', jobId: 'job', trackId: song.id, status }))
    renderWithApp(<OnDemandContext value={{ viewer: null, fetches }}>{bar(player('preparing', 'entry-fetched'))}</OnDemandContext>)
    const region = screen.getByRole('region', { name: 'Player' })
    update('queued')
    expect(within(region).queryByText('Waiting for the source…')).toBeNull()
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS + 100) })
    expect(within(region).getByText('Waiting for the source…')).toBeInTheDocument()
    update('downloading')
    expect(within(region).getByText('Getting the song…')).toBeInTheDocument()
    update('completed')
    expect(within(region).getByText('Still loading…')).toBeInTheDocument()
  })

  it('goes back to the artist once the music plays', () => {
    const session = { arrive: () => {} }
    function Bar() {
      const [state, setState] = useState<'preparing' | 'ready'>('preparing')
      useEffect(() => { session.arrive = () => setState('ready') })
      return bar(player(state, 'entry-back'))
    }
    renderWithApp(<Bar />)
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS + 100) })
    expect(screen.getByText('Still loading…')).toBeInTheDocument()
    act(() => session.arrive())
    expect(screen.queryByText('Still loading…')).toBeNull()
    expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull()
  })

  it('spins after six seconds while a song the server has is still loading or buffering, and says so after eight seconds', () => {
    renderWithApp(bar(player('ready', 'entry-stream', song, { waiting: true })))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).queryByRole('status', { name: 'Loading' })).toBeNull()
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS) })
    expect(within(within(region).getByRole('button', { name: 'Pause' })).getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS - LOADING_SPINNER_DELAY_MS + 100) })
    expect(within(region).getByText('Still loading…')).toBeInTheDocument()
  })

  it('does the same on a phone', () => {
    renderWithApp(<MiniPlayer liked={false} onToggleLike={() => {}} player={player('preparing', 'entry-phone')} onOpenNowPlaying={() => {}} />)
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).getByText(song.artistCredit)).toBeInTheDocument()
    expect(within(region).queryByRole('status', { name: 'Loading' })).toBeNull()
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS) })
    expect(within(within(region).getByRole('button', { name: 'Pause' })).getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS - LOADING_SPINNER_DELAY_MS + 100) })
    expect(within(region).getByText('Still loading…')).toBeInTheDocument()
  })
})

describe('PlayerBar while the browser holds the audio back', () => {
  it('shows Play, which plays', () => {
    const value = player('ready', 'entry-blocked', song, { playing: false, blocked: true })
    renderWithApp(bar(value))
    const region = screen.getByRole('region', { name: 'Player' })
    act(() => within(region).getByRole('button', { name: 'Play' }).click())
    expect(value.controls.togglePlay).toHaveBeenCalled()
    expect(within(region).queryByRole('button', { name: 'Pause' })).toBeNull()
  })
})

describe('VolumeControl', () => {
  it('unmutes to the volume muted elsewhere, for the same device', () => {
    const changed = vi.fn()
    const { unmount } = renderWithApp(<VolumeControl volume={0.6} deviceId="speaker" onChange={changed} />)
    act(() => screen.getByRole('button', { name: 'Mute' }).click())
    expect(changed).toHaveBeenLastCalledWith(0)
    unmount()
    // Another view of the same device, opened while muted.
    renderWithApp(<VolumeControl volume={0} deviceId="speaker" onChange={changed} />)
    act(() => screen.getByRole('button', { name: 'Unmute' }).click())
    expect(changed).toHaveBeenLastCalledWith(0.6)
  })
})

describe('PlayerBar while another device holds the session', () => {
  const desk = { id: 'desk', name: 'Desk Mac', kind: 'desktop' as const, canPlay: true, isActive: true, isCurrent: false, lastSeenAt: Date.now() }

  it.each([true, false])('uses the colored device button for remote playback (playing=%s)', playing => {
    renderWithApp(bar(player('ready', 'entry-remote', song, { playing, activeDeviceId: desk.id, devices: [...devices, desk] })))
    const region = screen.getByRole('region', { name: 'Player' })
    expect(within(region).getByRole('button', { name: 'Devices' })).toHaveClass('text-primary')
    expect(within(region).queryByText(/^(Playing|Paused) (on|in) /)).toBeNull()
    expect(within(region).queryByRole('button', { name: 'Play here' })).toBeNull()
  })

  it('shows reconnecting status and keeps transfer available in the device picker', () => {
    const value = player('ready', 'entry-away', song, { activeDeviceId: desk.id, away: { id: desk.id, device: desk } })
    renderWithApp(bar(value))
    const region = screen.getByRole('region', { name: 'Player' })
    const trigger = within(region).getByRole('button', { name: 'Devices' })
    expect(trigger).toHaveClass('text-primary')
    expect(within(region).queryByText('Reconnecting to Desk Mac…')).toBeNull()
    act(() => trigger.click())
    const picker = screen.getByRole('dialog', { name: 'Playback devices' })
    expect(within(picker).getByText('Reconnecting to Desk Mac…')).toBeInTheDocument()
    const thisTab = within(picker).getByRole('button', { name: /Move shared playback here/ })
    act(() => thisTab.focus())
    expect(value.controls.prepareHere).toHaveBeenCalled()
    act(() => thisTab.click())
    expect(value.controls.transfer).toHaveBeenCalledWith(thisDeviceId)
  })

  it('names the artist and lets a phone save the current song without opening Now Playing', () => {
    const open = vi.fn()
    const toggle = vi.fn()
    renderWithApp(<MiniPlayer player={player('ready', 'entry-phone')} liked={false} onToggleLike={toggle} onOpenNowPlaying={open} />)
    expect(screen.getByRole('button', { name: `Open Now Playing, ${song.title}` })).toHaveAccessibleDescription(song.artistCredit)
    act(() => screen.getByRole('button', { name: `Save ${song.title} to library` }).click())
    expect(toggle).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
  })

  it('keeps the artist visible on the mini player while a remote device reconnects', () => {
    const value = player('ready', 'entry-away', song, { activeDeviceId: desk.id, away: { id: desk.id, device: desk } })
    renderWithApp(<MiniPlayer liked={false} onToggleLike={() => {}} player={value} onOpenNowPlaying={() => {}} />)
    expect(screen.getByText(song.artistCredit)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Devices' })).toHaveClass('text-primary')
    expect(screen.queryByText('Reconnecting to Desk Mac…')).toBeNull()
  })
})

describe('SeekBar clock updates', () => {
  it('updates time labels, slider progress, and keyboard seeks without React re-renders during playback', () => {
    let nowMs = 0
    const clock = new PositionClock(() => nowMs)
    const onSeek = vi.fn()
    let renders = 0
    renderWithApp(
      <PositionContext value={clock}>
        <Profiler id="seekbar" onRender={() => { renders += 1 }}>
          <SeekBar durationMs={60_000} onSeek={onSeek} />
        </Profiler>
      </PositionContext>,
    )
    renders = 0
    for (let frame = 1; frame <= 300; frame += 1) {
      nowMs = Math.round(frame * (1000 / 60))
      act(() => clock.sync())
    }
    // 5 seconds at 60fps causes zero React re-renders.
    expect(renders).toBe(0)
    const slider = screen.getByRole('slider', { name: 'Seek' })
    expect(slider).toHaveAttribute('aria-valuenow', '5000')
    expect(slider).toHaveAttribute('aria-valuetext', '5 seconds elapsed, 55 seconds remaining')
    expect(screen.getByText('0:05')).toBeInTheDocument()
    expect(screen.getByText('−0:55')).toBeInTheDocument()

    // Keyboard seek steps from the live clock position even with zero React renders.
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(onSeek).toHaveBeenLastCalledWith(6000)
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(onSeek).toHaveBeenLastCalledWith(4000)
    fireEvent.keyDown(slider, { key: 'End' })
    expect(onSeek).toHaveBeenLastCalledWith(60_000)
    fireEvent.keyDown(slider, { key: 'Home' })
    expect(onSeek).toHaveBeenLastCalledWith(0)
  })

  it('pauses clock subscriptions while hidden behind an overlay and catches up when visible again', () => {
    let nowMs = 0
    const clock = new PositionClock(() => nowMs)
    function Harness() {
      const [visible, setVisible] = useState(false)
      return (
        <PositionContext value={clock}>
          <button type="button" onClick={() => setVisible(v => !v)}>Toggle visibility</button>
          <PlaybackVisibilityContext value={visible}>
            <SeekBar durationMs={120_000} onSeek={vi.fn()} />
          </PlaybackVisibilityContext>
        </PositionContext>
      )
    }
    renderWithApp(<Harness />)
    expect(screen.getByText('0:00')).toBeInTheDocument()

    nowMs = 30_000
    act(() => clock.sync())
    // While hidden, DOM text is not mutated.
    expect(screen.getByText('0:00')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Toggle visibility' }))
    expect(screen.getByText('0:30')).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Seek' })).toHaveAttribute('aria-valuenow', '30000')
  })
})
