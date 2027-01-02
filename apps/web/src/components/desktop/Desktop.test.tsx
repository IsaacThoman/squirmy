import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { onlineManager } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, type CSSProperties, type ReactNode } from 'react'
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as services from '@/api/services'
import { track } from '@/fixtures/catalog'
import { LoginView } from '@/components/auth/AuthViews'
import { AuthFrame } from '@/components/auth/AuthShell'
import { BackBreadcrumb } from '@/components/layout/BackBreadcrumb'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useShareNoticeAction } from '@/desktop/notice-action'
import { DesktopProvider } from '@/desktop/DesktopContext'
import { DesktopEntry } from '@/desktop/DesktopEntry'
import { useDesktop, type DesktopChromeState } from '@/desktop/context'
import { runtimeServerUrl, runtimeSessionToken, runtimeTransportUrl, type DesktopProbeResult } from '@/lib/desktop'
import { claimTabDevice } from '@/lib/device'
import { installBridge, saved, song } from '@/test/desktop'
import { fakeServices } from '@/test/fake-services'
import { DesktopFrame } from './DesktopFrame'
import { DesktopSettingsPanel } from './DesktopSettingsPanel'
import { MiniPlayerWindow } from './MiniPlayerWindow'

afterEach(() => {
  delete window.squirmyDesktop
  delete document.documentElement.dataset.desktopFullscreen
  delete document.documentElement.dataset.desktopMaximized
  delete document.documentElement.dataset.density
  vi.restoreAllMocks()
})

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const base: DesktopChromeState = {
  sidebarWidth: 264, collapsed: false, mobile: false, drawerOpen: false, transitions: true,
  nowPlayingOpen: false, modalOpen: false, lyricsOpen: false, queueOpen: false,
}

function ChromeControls() {
  const { setChrome } = useDesktop()!
  return (
    <>
      <button onClick={() => setChrome(base)}>Library</button>
      <button onClick={() => setChrome({ ...base, collapsed: true })}>Fold</button>
      <button onClick={() => setChrome({ ...base, mobile: true })}>Narrow</button>
      <button onClick={() => setChrome({ ...base, mobile: true, drawerOpen: true })}>Drawer</button>
      <button onClick={() => setChrome({ ...base, onArtwork: { '--background': '#abcdef' } as CSSProperties })}>Cover</button>
      <button onClick={() => setChrome({ ...base, nowPlayingArtwork: { '--background': '#123456' } as CSSProperties })}>Player</button>
    </>
  )
}

async function mount(children: ReactNode, os: 'darwin' | 'win32' = 'win32') {
  const native = installBridge(os)
  vi.mocked(native.bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
  function Ready() {
    const desktop = useDesktop()!
    return desktop.active ? <div data-testid="ready">{children}</div> : null
  }
  render(<MemoryRouter><TooltipProvider><DesktopProvider><DesktopFrame><Ready /></DesktopFrame></DesktopProvider></TooltipProvider></MemoryRouter>)
  await screen.findByTestId('ready')
  return native
}

describe('DesktopTitleBar', () => {
  it('keeps the macOS traffic light area clear when folding or opening the drawer', async () => {
    const { fullscreen } = await mount(<ChromeControls />, 'darwin')
    const cap = () => document.querySelector('[data-desktop-cap]')
    click('Library')
    expect(cap()).toHaveStyle({ width: 'var(--sidebar-width, 264px)' })
    expect(cap()).toContainElement(document.querySelector('[data-desktop-drag]'))
    expect(document.querySelector('[data-desktop-titlebar]')?.parentElement).toBe(document.body)
    expect(document.querySelector('[data-desktop-captions]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull()
    click('Fold')
    expect(cap()).toHaveStyle({ width: '52px' })
    expect(document.querySelector('[data-desktop-titlebar] > [data-desktop-drag]')).toBeInTheDocument()
    expect(cap()).not.toContainElement(document.querySelector('[data-desktop-drag]'))
    expect(document.querySelector('[data-cap-divider]')).toHaveClass('opacity-0')
    expect(document.querySelector('[data-desktop-band]')).not.toHaveClass('opacity-0')
    click('Drawer')
    expect(cap()).toBeNull()
    expect(document.querySelector('[data-desktop-drawer]')).not.toHaveClass('-translate-x-full')
    act(() => fullscreen.send(true))
    expect(document.querySelector('[data-desktop-drag]')).toBeNull()
    expect(document.documentElement.dataset.desktopFullscreen).toBe('true')
  })

  it('uses the title bar for the page only while the Mac sidebar shields the traffic lights', async () => {
    const { bridge, command, fullscreen } = installBridge('darwin')
    vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
    vi.mocked(bridge.session.load).mockResolvedValue({ serverUrl: saved.baseUrl, token: 'old', savedAt: saved.lastUsedAt })
    vi.spyOn(services, 'createServices').mockResolvedValue(fakeServices().services)
    render(<MemoryRouter useTransitions={false}><DesktopEntry /></MemoryRouter>)
    const heading = await screen.findByRole('heading', { name: 'Listen now' })
    const pane = () => heading.closest('[data-titlebar-header]')
    expect(pane()).toHaveAttribute('data-titlebar-header', 'drag')
    expect(pane()!.firstElementChild).toHaveClass('desktop-drag', 'pointer-events-none')
    await act(async () => command.send('toggle-sidebar'))
    expect(pane()).toBeNull()
    await act(async () => command.send('toggle-sidebar'))
    expect(pane()).not.toBeNull()
    act(() => fullscreen.send(true))
    expect(pane()).toBeNull()
  })

  it('starts the page at the top of a wide Windows window, beside the caption buttons', async () => {
    const { bridge, command, fullscreen } = installBridge()
    vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
    vi.mocked(bridge.session.load).mockResolvedValue({ serverUrl: saved.baseUrl, token: 'old', savedAt: saved.lastUsedAt })
    vi.spyOn(services, 'createServices').mockResolvedValue(fakeServices().services)
    render(<MemoryRouter useTransitions={false}><DesktopEntry /></MemoryRouter>)
    const heading = await screen.findByRole('heading', { name: 'Listen now' })
    const pane = () => heading.closest('[data-titlebar-header]')
    const strip = () => document.querySelector('[data-desktop-titlebar] > [data-desktop-drag]')
    expect(pane()).toHaveClass('-mt-(--desktop-top)')
    // Drawn over the page, the title bar's own strip would swallow clicks on what is up there.
    expect(strip()).toBeNull()
    expect(pane()!.firstElementChild).toHaveClass('desktop-drag', 'pointer-events-none')
    const mark = () => document.querySelector('[data-desktop-identity] img')
    expect(mark()).toHaveAttribute('width', '24')
    expect(mark()?.closest('a')).toHaveClass('size-9')
    await act(async () => command.send('toggle-sidebar'))
    expect(pane()).toHaveClass('-mt-(--desktop-top)')
    expect(mark()).toHaveAttribute('width', '24')
    expect(mark()?.closest('button')).toHaveClass('size-9')
    await act(async () => command.send('toggle-sidebar'))
    act(() => fullscreen.send(true))
    expect(pane()).toBeNull()
    expect(screen.getByRole('link', { name: 'Squirmy home' }).querySelector('img')).toHaveAttribute('width', '30')
  })

  it('excludes just the Back button from window dragging on a detail page', async () => {
    render(<MemoryRouter initialEntries={['/library']}><BackBreadcrumb /><Link to="/mix/1">Mix</Link></MemoryRouter>)
    fireEvent.click(screen.getByRole('link', { name: 'Mix' }))
    const back = await screen.findByRole('button', { name: 'Back to Library' })
    // Electron uses element bounds even for pointer-events: none. Check its exclusions against the rendered row.
    const css = readFileSync(join(import.meta.dirname, '../../index.css'), 'utf8')
    const exclusions = css.match(/:is\(([^()]*)\)\s*\{\s*-webkit-app-region: no-drag;/)![1]
    expect(back.matches(exclusions)).toBe(true)
    expect(back.closest('nav')!.matches(exclusions)).toBe(false)
  })

  it('subscribes to Snap and fullscreen, and uses artwork only on the active surface', async () => {
    const { bridge, maximized, fullscreen } = await mount(<ChromeControls />)
    click('Library')
    expect(document.querySelector('[data-desktop-identity]')).toBeInTheDocument()
    click('Minimize')
    click('Maximize')
    act(() => maximized.send(true))
    click('Restore')
    click('Close')
    expect(bridge.windowControls.minimize).toHaveBeenCalledOnce()
    expect(bridge.windowControls.toggleMaximize).toHaveBeenCalledTimes(2)
    expect(bridge.windowControls.close).toHaveBeenCalledOnce()
    expect(document.documentElement.dataset.desktopMaximized).toBe('true')
    click('Cover')
    const surface = document.querySelector<HTMLElement>('[data-desktop-titlebar]')!
    expect(surface).toHaveAttribute('data-on-artwork', '')
    expect(surface.style.getPropertyValue('--background')).toBe('#abcdef')
    click('Narrow')
    expect(surface).toHaveTextContent('Squirmy')
    click('Player')
    expect(surface).not.toHaveTextContent('Squirmy')
    expect(surface.querySelector('img')).toBeNull()
    expect(surface.querySelector('[data-desktop-cap]')).toBeNull()
    expect(surface.style.getPropertyValue('--background')).toBe('#123456')
    fireEvent.keyDown(window, { key: 'Alt' })
    fireEvent.keyUp(window, { key: 'Alt' })
    expect(bridge.windowControls.showAppMenu).toHaveBeenCalledWith({ x: 8, y: 42 })
    act(() => fullscreen.send(true))
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull()
    act(() => fullscreen.send(false))
    expect(button('Restore')).toBeVisible()
  })
})

async function firstRun() {
  const native = installBridge()
  render(<StrictMode><MemoryRouter><DesktopEntry /></MemoryRouter></StrictMode>)
  const field = await screen.findByLabelText('Server address')
  return { ...native, field }
}

describe('DesktopConnectView and DesktopServerIdentity', () => {
  it('keeps the installation guide separate, merges local discovery, and restores the input after external sign-in', async () => {
    const { bridge, discovery, field } = await firstRun()
    expect(screen.getByRole('heading', { name: 'Connect to a server' })).toBeVisible()
    expect(field).toHaveFocus()
    expect(bridge.servers.probe).not.toHaveBeenCalled()
    click('Get Squirmy Server')
    expect(bridge.openExternal).toHaveBeenCalledWith('https://github.com/IsaacThoman/squirmy/blob/main/docs/server/desktop.md')
    fireEvent.change(field, { target: { value: 'music.test' } })
    const local = { id: 'local', baseUrl: 'http://127.0.0.1:4747', local: true, version: '1', needsSetup: false, name: 'Desk' }
    act(() => discovery.send({ searching: false, permissionDenied: false, servers: [local, { ...local, ...saved }] }))
    expect(screen.getAllByText('Online')).toHaveLength(2)
    expect(screen.getAllByText(saved.baseUrl)).toHaveLength(1)
    expect(button(/Desk.*This computer/)).toBeVisible()
    click('Other music servers')
    expect(screen.getByText('Connect directly from Squirmy Desktop Client.')).toBeVisible()
    expect(screen.getAllByRole('radio')).toHaveLength(6)
    click('Back to server selection')
    expect(screen.getByLabelText('Server address')).toHaveValue('music.test')
    expect(bridge.servers.stopDiscovery).toHaveBeenCalled()
  })

  it('cancels an in-flight probe on Escape and ignores its eventual success', async () => {
    const { bridge, field } = await firstRun()
    let resolve!: (result: DesktopProbeResult) => void
    vi.mocked(bridge.servers.probe).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    fireEvent.change(field, { target: { value: 'slow.test' } })
    click('Connect')
    expect(button('Connecting…')).toBeDisabled()
    button('Refresh').focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(field).toHaveFocus()
    expect(button('Connect')).toBeEnabled()
    expect(field).toHaveValue('slow.test')
    await act(async () => resolve({ ok: true, serverName: 'Late', baseUrl: saved.baseUrl, version: '1', needsSetup: false }))
    expect(bridge.session.load).not.toHaveBeenCalled()
  })

  it('keeps labels and validation messages local to each simultaneous login form', async () => {
    const user = userEvent.setup()
    const props = { version: '1', newAccounts: 'off' as const, onSubmit: vi.fn() }
    render(<MemoryRouter><LoginView {...props} serverName="Kitchen" /><LoginView {...props} serverName="Office" /></MemoryRouter>)
    const ids = new Set<string>()
    for (const card of screen.getAllByRole('main')) {
      const form = within(card)
      await user.click(form.getByRole('button', { name: 'Sign in' }))
      for (const label of ['Username', 'Password']) {
        const input = form.getByLabelText(label)
        await user.click(form.getByText(label))
        expect(input).toHaveFocus()
        const message = input.getAttribute('aria-describedby')!
        expect(card).toContainElement(document.getElementById(message))
        ids.add(input.id)
        ids.add(message)
      }
    }
    expect(ids.size).toBe(8)
  })

  it('shows failures at their origin and ignores a stale success after editing', async () => {
    const { bridge, field, discovery } = await firstRun()
    act(() => discovery.send({ servers: [], permissionDenied: true, searching: false }))
    expect(screen.getByText(/Local network access is off/)).toBeVisible()
    click('Refresh')
    expect(await screen.findByText(/No servers found/)).toBeVisible()
    vi.mocked(bridge.servers.probe).mockResolvedValueOnce({ ok: false, code: 'unreachable', message: '', host: 'no.test' })
    fireEvent.change(field, { target: { value: 'no.test' } })
    click('Connect')
    await screen.findByText('Try again')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveFocus()
    let resolve!: (value: DesktopProbeResult) => void
    vi.mocked(bridge.servers.probe).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    click('Try again')
    expect(button('Connecting…')).toBeDisabled()
    fireEvent.change(field, { target: { value: 'yes.test' } })
    await act(async () => resolve({ ok: true, serverName: 'Old', baseUrl: saved.baseUrl, version: '1', needsSetup: false }))
    expect(bridge.session.load).not.toHaveBeenCalled()
    expect(button('Connect')).toBeEnabled()
  })

  it('confirms changed hosts before loading any credentials, and logs in against the resolved transport', async () => {
    const { bridge, field } = await firstRun()
    const { services: fake } = fakeServices({ user: null, status: { serverName: saved.name } })
    const create = vi.spyOn(services, 'createServices').mockResolvedValue(fake)
    vi.mocked(bridge.servers.resolveTransportUrl).mockResolvedValue('http://127.0.0.1:5499/music')
    vi.mocked(bridge.servers.probe).mockResolvedValueOnce({ ok: true, hostChanged: true, originalHost: 'old.test', serverName: saved.name, version: '1', baseUrl: saved.baseUrl, needsSetup: false })
    fireEvent.change(field, { target: { value: 'old.test' } })
    click('Connect')
    const confirm = await screen.findByRole('dialog', { name: 'Connect to a different host?' })
    expect(bridge.session.load).not.toHaveBeenCalled()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Connect' }))
    await screen.findByText('Sign in to Kitchen')
    expect(screen.getByText(saved.baseUrl)).toBeVisible()
    expect(button('Change server')).toBeVisible()
    expect(screen.queryByText(/Welcome back/)).toBeNull()
    expect(runtimeTransportUrl()).toBe('http://127.0.0.1:5499/music')
    expect(create.mock.calls[0][1]).toMatchObject({ client: 'desktop', baseUrl: runtimeTransportUrl() })
    expect(screen.getByLabelText('Username')).toHaveValue('alex')
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'example-password' } })
    click('Sign in')
    await waitFor(() => expect(bridge.session.store).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: saved.baseUrl, token: 'token', userId: expect.any(String), username: expect.any(String) })))
    await waitFor(() => expect(runtimeSessionToken()).toBe('token'))
  })

  it('requires confirmation before removing a saved shortcut', async () => {
    const user = userEvent.setup()
    const { bridge } = await firstRun()
    await user.click(button('Options for Kitchen'))
    await user.click(await screen.findByText('Remove from saved servers…'))
    const confirm = await screen.findByRole('dialog', { name: 'Remove Kitchen from saved servers?' })
    expect(bridge.servers.remove).not.toHaveBeenCalled()
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(bridge.servers.remove).toHaveBeenCalledWith(saved.id))
    expect(bridge.session.clear).not.toHaveBeenCalled()
  })

  it('keeps the current session while staging another login, restores it on Escape and supports protocol URLs', async () => {
    const { bridge, protocol } = installBridge()
    vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
    vi.mocked(bridge.session.load).mockResolvedValue({ serverUrl: saved.baseUrl, token: 'original', savedAt: saved.lastUsedAt })
    vi.spyOn(services, 'createServices').mockImplementation(async () => fakeServices({ user: null, status: { serverName: saved.name } }).services)
    render(<MemoryRouter><DesktopEntry /></MemoryRouter>)
    await screen.findByText('Sign in to Kitchen')
    click('Change server')
    expect(await screen.findByText('Current')).toBeVisible()
    click('Cancel')
    expect(button('Change server')).toBeVisible()
    act(() => protocol.send('squirmy://connect?url=https%3A%2F%2Fother.test'))
    expect(screen.getByLabelText('Server address')).toHaveValue('https://other.test')
    click('Sign in with another account…')
    await screen.findByRole('heading', { name: 'Sign in to Kitchen' })
    expect(runtimeServerUrl()).toBe(saved.baseUrl)
    expect(bridge.session.clear).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    await screen.findByText('Current')
    click(/Kitchen.*Current/)
    expect(button('Change server')).toBeVisible()
  })

  it('displays the server version under auth cards independently from the client build', async () => {
    await mount(<AuthFrame title="Test" version="1.2"><input /></AuthFrame>)
    expect(screen.getByText(saved.baseUrl)).toBeVisible()
    expect(screen.getByText('Squirmy Server 1.2')).toBeVisible()
    click('Change server')
    expect(screen.queryByText(saved.baseUrl)).toBeNull()
  })
})

it('drains cold-start URLs once and routes signed-in pairing links with their query intact', async () => {
  const { bridge, protocol } = installBridge()
  const { services: fake, api } = fakeServices()
  vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
  vi.mocked(bridge.session.load).mockResolvedValue({ serverUrl: saved.baseUrl, token: 'original', savedAt: saved.lastUsedAt })
  vi.mocked(bridge.takePendingProtocolUrls).mockResolvedValueOnce([
    'squirmy://pair?code=FIRST', 'https://unrelated.test',
    'squirmy://pair?code=ABCD-2345&server=https%3A%2F%2Fhome.test',
  ])
  vi.spyOn(services, 'createServices').mockResolvedValue(fake)
  function Path() {
    const location = useLocation()
    const navigate = useNavigate()
    return <button onClick={() => navigate(-1)}>{location.pathname + location.search}</button>
  }
  render(<StrictMode><MemoryRouter useTransitions={false}><DesktopEntry /><Path /></MemoryRouter></StrictMode>)
  await screen.findByRole('heading', { name: 'Sign in Living Room Apple TV?' })
  expect(bridge.takePendingProtocolUrls).toHaveBeenCalledOnce()
  expect(api.auth.lookupTvPairing).toHaveBeenCalledWith({ code: 'ABCD2345' })
  expect(api.auth.approveTvPairing).not.toHaveBeenCalled()
  click('/pair?code=ABCD-2345&server=https%3A%2F%2Fhome.test')
  expect(await screen.findByLabelText('Code')).toHaveValue('FIRST')
  act(() => protocol.send('squirmy://pair?code=TEST'))
  expect(await screen.findByLabelText('Code')).toHaveValue('TEST')
})

it('keeps local playback and the Mini Player alive through a pairing link and approval', async () => {
  const { bridge, protocol, command } = installBridge()
  const { services: fake, socket } = fakeServices()
  vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
  vi.mocked(bridge.session.load).mockResolvedValue({ serverUrl: saved.baseUrl, token: 'original', savedAt: saved.lastUsedAt })
  vi.spyOn(services, 'createServices').mockResolvedValue(fake)
  const item = track('night-swimming')
  const format = { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, bytes: null }
  vi.mocked(fake.api.streaming.playback).mockResolvedValue({
    ...format, trackId: item.id, albumId: null, fileId: '00000000-0000-4000-8000-000000000001',
    url: '/api/v1/stream/test', expiresAt: new Date(Date.now() + 3600000).toISOString(),
    profile: 'original', transcoded: false, mime: 'audio/flac', durationMs: item.durationMs,
    source: { ...format, channels: 2, versionId: null }, normalization: null, transcodeReason: null, timing: null,
  })
  render(<MemoryRouter useTransitions={false}><DesktopEntry /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Listen now' })
  const { device } = await claimTabDevice()
  act(() => {
    socket.serverApply({ type: 'playTracks', seed: 1, tracks: [{ trackId: item.id, durationMs: item.durationMs }] })
    socket.serverApply({ type: 'transfer', deviceId: device.id, play: true })
  })
  const entryId = socket.session.current!.id
  const engine = window.squirmyPageEngine!
  await waitFor(() => expect(engine.getStatus().entryId).toBe(entryId))
  await waitFor(() => expect(bridge.playback.publishState).toHaveBeenCalledWith(expect.objectContaining({ title: item.title, playingLocally: true })))
  const stop = vi.spyOn(engine, 'stop')

  await act(async () => protocol.send('squirmy://pair?code=ABCD-2345'))
  await screen.findByRole('heading', { name: 'Sign in Living Room Apple TV?' })
  expect(engine.getStatus().entryId).toBe(entryId)
  act(() => command.send('toggle-like'))
  await waitFor(() => expect(item.liked ? fake.api.userdata.unlike : fake.api.userdata.like).toHaveBeenCalledExactlyOnceWith('track', item.id))
  click('Approve TV')
  fireEvent.click(await screen.findByRole('link', { name: 'Done' }))
  await screen.findByRole('heading', { name: 'Listen now' })
  await waitFor(() => expect(bridge.playback.publishState).toHaveBeenLastCalledWith(expect.objectContaining({ canLike: true })))
  expect(stop).not.toHaveBeenCalled()
  expect(fake.api.streaming.playback).toHaveBeenCalledOnce()
  expect(bridge.playback.publishState).not.toHaveBeenCalledWith(expect.objectContaining({ signedIn: false }))
})

describe('MiniPlayerWindow', () => {
  it('seeks by click, drag and keyboard and follows the next playback anchor', () => {
    const { playback, bridge } = installBridge('win32', 'mini')
    render(<MiniPlayerWindow />)
    const slider = () => screen.getByRole('slider', { name: 'Seek' })
    expect(slider()).toHaveAttribute('aria-disabled', 'true')
    act(() => playback.send({ ...song, playing: false }))
    const thumb = slider()
    expect(thumb).toHaveAttribute('aria-valuetext', '10 seconds elapsed, 2 minutes 50 seconds remaining')
    const bar = thumb.closest<HTMLElement>('.touch-none')!
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 24))
    vi.spyOn(bar, 'hasPointerCapture').mockReturnValue(true)
    fireEvent.pointerDown(bar, { pointerId: 1, clientX: 50 })
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 50 })
    expect(bridge.playback.seek).toHaveBeenLastCalledWith(45000)
    fireEvent.pointerDown(bar, { pointerId: 2, clientX: 100 })
    fireEvent.pointerMove(bar, { pointerId: 2, clientX: 150 })
    expect(thumb).toHaveAttribute('aria-valuenow', '135000')
    expect(bridge.playback.seek).toHaveBeenCalledOnce()
    fireEvent.pointerUp(bar, { pointerId: 2, clientX: 150 })
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) fireEvent.keyDown(thumb, { key })
    expect(vi.mocked(bridge.playback.seek).mock.calls.flat()).toEqual([45000, 135000, 130000, 135000, 0, 180000])
    act(() => playback.send({ ...song, playing: false, positionMs: 42000 }))
    expect(thumb).toHaveAttribute('aria-valuenow', '42000')
  })

  it('stays read-only until a track arrives and follows external media and appearance changes', async () => {
    const { bridge, playback, appearance } = installBridge('darwin', 'mini')
    render(<MiniPlayerWindow />)
    expect(screen.getByText('Nothing playing')).toBeVisible()
    expect(button('Play')).toBeDisabled()
    act(() => {
      playback.send({ ...song, remoteDeviceName: 'Studio', playingLocally: false })
      appearance.send({ mode: 'system', resolved: 'light', css: '', theme: 'ocean', backgroundColor: '#ffffff', density: 'compact' })
    })
    expect(screen.getByText('Playing on Studio')).toBeVisible()
    expect(screen.getByText('Daylight')).toBeVisible()
    expect(screen.getByText('Amber')).toBeVisible()
    expect(document.documentElement.dataset.density).toBe('compact')
    click('Previous')
    click('Pause')
    click('Next')
    click('Save Daylight to library')
    fireEvent.keyDown(window, { key: ' ' })
    fireEvent.keyDown(button('Next'), { key: ' ' })
    expect(vi.mocked(bridge.playback.sendAction).mock.calls.flat()).toEqual(['previous', 'play-pause', 'next', 'toggle-like', 'play-pause'])
    click('Show main window')
    await waitFor(() => expect(bridge.windowControls.showMain).toHaveBeenCalledOnce())
    click('Close Mini Player')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(bridge.miniPlayer.close).toHaveBeenCalledTimes(3)
  })
})

describe('DesktopSettingsPanel', () => {
  it.each([
    ['win32', ['Ctrl+K', 'Ctrl+Shift+M', 'Shift+←', 'Shift+→']],
    ['darwin', ['⌘K', '⌘⇧M', '⇧←', '⇧→']],
  ] as const)('uses %s shortcut notation', async (os, shortcuts) => {
    await mount(<DesktopSettingsPanel />, os)
    for (const shortcut of shortcuts) expect(screen.getByText(shortcut)).toBeVisible()
  })

  it('follows all updater states and confirms before interrupting playback', async () => {
    const { bridge, update } = await mount(<DesktopSettingsPanel username="alex" />)
    expect(screen.getByText(saved.baseUrl)).toBeVisible()
    expect(button('Switch server…')).toBeEnabled()
    click('Check for updates')
    expect(bridge.updater.check).toHaveBeenCalledOnce()
    expect(screen.getByText('Checking for updates…')).toBeVisible()
    act(() => update.send({ status: 'idle', upToDate: true }))
    expect(screen.getByText('You’re up to date.')).toBeVisible()
    act(() => update.send({ status: 'downloading', version: '3', percent: 42 }))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42')
    act(() => update.send({ status: 'downloading', percent: null }))
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
    act(() => update.send({ status: 'error', kind: 'check' }))
    expect(screen.getByText('Couldn’t check for updates.')).toBeVisible()
    act(() => update.send({ status: 'error', kind: 'download' }))
    expect(screen.getByText('Download interrupted.')).toBeVisible()
    expect(button('Try again')).toBeEnabled()
    act(() => update.send({ status: 'unsupported' }))
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull()
    expect(screen.getByText('Download new versions manually.')).toBeVisible()
    click('View releases')
    expect(bridge.openExternal).toHaveBeenCalledWith('https://github.com/IsaacThoman/squirmy/releases')
    act(() => update.send({ status: 'ready', version: '3' }))
    expect(screen.queryByRole('button', { name: 'View releases' })).toBeNull()
    vi.mocked(bridge.playback.getSnapshot).mockResolvedValue(song)
    click('Restart to update')
    const dialog = await screen.findByRole('dialog', { name: 'Restart Squirmy and interrupt playback?' })
    expect(bridge.updater.restartAndInstall).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restart to update' }))
    await waitFor(() => expect(bridge.updater.restartAndInstall).toHaveBeenCalledOnce())
  })

  it('persists the close preference and rolls back start at login when the OS refuses it', async () => {
    const { bridge } = await mount(<DesktopSettingsPanel />)
    const close = screen.getByRole('switch', { name: 'Keep playing in system tray when closed' })
    fireEvent.click(close)
    await waitFor(() => expect(close).toBeEnabled())
    expect(close).not.toBeChecked()
    expect(bridge.preferences.update).toHaveBeenCalledWith({ keepPlayingOnClose: false })
    const start = screen.getByRole('switch', { name: 'Start at login' })
    vi.mocked(bridge.preferences.update).mockRejectedValueOnce(new Error())
    fireEvent.click(start)
    expect(start).toBeChecked()
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t change Start at login')
    expect(start).not.toBeChecked()
  })
})

it('controls one signed-in player, keeps the old socket during a switch, and restores Settings after shortcuts', async () => {
  const { bridge, command, fullscreen } = installBridge()
  const { services: fake, socket } = fakeServices()
  vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
  vi.mocked(bridge.session.load).mockResolvedValue({ serverUrl: saved.baseUrl, token: 'old', savedAt: saved.lastUsedAt })
  vi.spyOn(services, 'createServices').mockResolvedValue(fake)
  render(<MemoryRouter useTransitions={false}><DesktopEntry /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Listen now' })
  const title = document.querySelector<HTMLElement>('[data-desktop-titlebar]')!
  expect(within(title).getByRole('link', { name: 'Squirmy home' })).toBeVisible()
  expect(socket.connected).toBe(true)
  await act(async () => command.send('repeat-one'))
  await waitFor(() => expect(socket.session.repeat).toBe('one'))
  await act(async () => command.send('toggle-sidebar'))
  expect(within(title).getByRole('button', { name: 'Open sidebar' })).toBeVisible()
  expect(bridge.playback.publishState).toHaveBeenCalledWith(expect.objectContaining({ signedIn: true, sidebarOpen: false }))
  await act(async () => command.send('switch-server'))
  await screen.findByText('Current')
  expect(socket.connected).toBe(true)
  expect(runtimeSessionToken()).toBe('old')
  click('Cancel')
  expect(socket.connected).toBe(true)
  await act(async () => command.send('settings'))
  const settings = await screen.findByRole('dialog', { name: 'Settings' })
  fireEvent.click(within(settings).getByRole('button', { name: 'Desktop' }))
  click('All keyboard shortcuts')
  const shortcuts = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
  expect(shortcuts).toHaveClass('dialog-centered')
  for (const [label, keys] of [
    ['Search and commands', 'CtrlK'], ['Search', '/orCtrlF'], ['Fold the sidebar', 'CtrlB'], ['Settings', 'Ctrl,'],
    ['Mini Player', 'CtrlShiftM'], ['Toggle window full screen', 'F11'], ['Close window', 'CtrlWorAltF4'], ['Quit Squirmy', 'CtrlQ'],
  ]) expect(within(shortcuts).getByText(label).nextElementSibling).toHaveTextContent(keys)
  fireEvent.click(within(shortcuts).getByRole('button', { name: 'Close' }))
  await screen.findByText('All keyboard shortcuts')
  fireEvent.keyDown(document, { key: 'Escape' })
  await act(async () => command.send('toggle-now-playing'))
  await screen.findByRole('dialog', { name: 'Now Playing' })
  const minimize = within(title).getByRole('button', { name: 'Minimize' })
  expect(minimize.closest('[data-desktop-captions]')).toHaveClass('pointer-events-auto')
  expect(fireEvent.pointerDown(minimize)).toBe(false)
  click('Full screen')
  expect(bridge.windowControls.setFullscreen).toHaveBeenCalledWith(true)
  expect(bridge.miniPlayer.setSuppressedForLeanBack).toHaveBeenCalledWith(true)
  act(() => fullscreen.send(true))
  expect(document.querySelector('[data-desktop-captions]')).toBeNull()
  act(() => fullscreen.send(false))
  expect(bridge.miniPlayer.setSuppressedForLeanBack).toHaveBeenLastCalledWith(false)
  expect(button('Full screen')).toBeVisible()
})

it('commits a redirected server switch only after the new login succeeds and ignores a late 401', async () => {
  const { bridge, command } = installBridge()
  const old = fakeServices()
  const next = fakeServices({ status: { serverName: 'Office' } })
  const secondUrl = 'https://office.test'
  vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
  vi.mocked(bridge.session.load).mockResolvedValueOnce({ serverUrl: saved.baseUrl, token: 'old', savedAt: saved.lastUsedAt })
  vi.mocked(bridge.servers.probe).mockResolvedValueOnce({
    ok: true, baseUrl: secondUrl, serverName: 'Office', version: '1', needsSetup: false, hostChanged: true, originalHost: 'office.local',
  })
  const create = vi.spyOn(services, 'createServices').mockResolvedValueOnce(old.services).mockResolvedValue(next.services)
  render(<MemoryRouter useTransitions={false}><DesktopEntry /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Listen now' })
  await act(async () => command.send('switch-server'))
  fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'office.local' } })
  click('Connect')
  const confirm = await screen.findByRole('dialog', { name: 'Connect to a different host?' })
  fireEvent.click(within(confirm).getByRole('button', { name: 'Connect' }))
  await screen.findByRole('heading', { name: 'Sign in to Office' })
  expect(runtimeServerUrl()).toBe(saved.baseUrl)
  expect(old.socket.connected).toBe(true)
  expect(next.socket.connected).toBe(false)
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alex' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'example-password' } })
  click('Sign in')
  await waitFor(() => expect(runtimeServerUrl()).toBe(secondUrl))
  await waitFor(() => expect(next.socket.connected).toBe(true))
  expect(old.socket.connected).toBe(false)
  expect(bridge.session.setActiveServerUrl).toHaveBeenLastCalledWith(secondUrl)
  act(() => create.mock.calls[0][1]?.onUnauthorized?.())
  expect(runtimeSessionToken()).toBe('token')
  expect(bridge.session.clear).not.toHaveBeenCalled()
})

it('routes Mini Player Undo to the active queue edit once and expires it on dismissal', async () => {
  const { playback } = installBridge('win32', 'mini')
  const run = vi.fn()
  const message = 'Removed from queue'
  function MainNotice() {
    useShareNoticeAction({ key: 'notice', message, tone: 'info', action: { label: 'Undo', run } })
    return null
  }
  render(<><MainNotice /><MiniPlayerWindow /></>)
  act(() => playback.send({ ...song, statusMessage: message, statusTone: 'info' }))
  const undo = await screen.findByRole('button', { name: 'Undo' })
  fireEvent.click(undo)
  fireEvent.click(undo)
  await waitFor(() => expect(run).toHaveBeenCalledOnce())
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
})

it('clears the desktop session immediately when logging out offline', async () => {
  const { bridge } = installBridge()
  const { services: fake, api, socket } = fakeServices({ status: { serverName: saved.name } })
  vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
  vi.mocked(bridge.session.load).mockResolvedValue({ serverUrl: saved.baseUrl, token: 'old', savedAt: saved.lastUsedAt })
  vi.spyOn(services, 'createServices').mockResolvedValue(fake)
  api.auth.logout.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const { unmount } = render(<MemoryRouter useTransitions={false}><DesktopEntry /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Listen now' })
  expect(runtimeSessionToken()).toBe('old')
  act(() => onlineManager.setOnline(false))
  try {
    await userEvent.click(button('Account, Alex Rivera'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Log out' }))
    await screen.findByRole('heading', { name: 'Sign in to Kitchen' })
    expect(bridge.session.clear).toHaveBeenCalledExactlyOnceWith(saved.baseUrl)
    expect(runtimeSessionToken()).toBeNull()
    expect(socket.connected).toBe(false)
  } finally {
    unmount()
    onlineManager.setOnline(true)
  }
})

it('exchanges a native SSO code once and signs out in place on the connected server', async () => {
  const { bridge, command, protocol, seek } = installBridge()
  const { services: fake, socket } = fakeServices({ user: null, status: { serverName: 'Kitchen', ssoName: 'Authelia' } })
  vi.mocked(bridge.session.getActiveServerUrl).mockResolvedValue(saved.baseUrl)
  vi.spyOn(services, 'createServices').mockResolvedValue(fake)
  render(<MemoryRouter useTransitions={false}><DesktopEntry /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Authelia' }))
  await waitFor(() => expect(bridge.openExternal).toHaveBeenCalledOnce())
  await act(async () => protocol.send('squirmy://auth/sso?code=single-use'))
  await screen.findByRole('heading', { name: 'Listen now' })
  expect(fake.api.auth.ssoExchange).toHaveBeenCalledWith({
    code: 'single-use', verifier: expect.any(String), device: expect.objectContaining({ kind: 'desktop' }),
  })
  await act(async () => protocol.send('squirmy://auth/sso?code=single-use'))
  expect(fake.api.auth.ssoExchange).toHaveBeenCalledOnce()
  expect(runtimeSessionToken()).toBe('token')
  const item = track('night-swimming')
  act(() => socket.serverApply({ type: 'playTracks', seed: 1, tracks: [{ trackId: item.id, durationMs: item.durationMs }] }))
  await waitFor(() => expect(document.title).toBe('Night Swimming · Mira Vale'))
  act(() => seek.send(42000))
  await waitFor(() => expect(socket.commands).toContainEqual({ type: 'seek', positionMs: 42000 }))
  await act(async () => command.send('settings'))
  const settings = await screen.findByRole('dialog', { name: 'Settings' })
  fireEvent.click(within(settings).getByRole('button', { name: 'Account' }))
  click('Log out')
  await screen.findByRole('heading', { name: 'Sign in to Kitchen' })
  expect(document.title).toBe('Squirmy')
  expect(bridge.session.clear).toHaveBeenCalledWith(saved.baseUrl)
  expect(socket.connected).toBe(false)
  expect(runtimeSessionToken()).toBeNull()
  expect(runtimeServerUrl()).toBe(saved.baseUrl)
  expect(button('Change server')).toBeVisible()
})
