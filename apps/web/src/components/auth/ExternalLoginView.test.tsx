import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { claimTabDevice } from '@/lib/device'
import { ExternalLoginView } from './ExternalLoginView'

const address = 'https://media.example.com/plex'

function plexServer(options: { expired?: boolean; onCancel?: () => void } = {}) {
  const calls: { url: string; token: string | null }[] = []
  let polls = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, token: new Headers(init.headers).get('X-Plex-Token') })
    if (url === 'https://second.example.com/' && options.onCancel) {
      return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => {
        options.onCancel?.()
        reject(new DOMException('Canceled', 'AbortError'))
      }))
    }
    const json = (value: unknown) => new Response(JSON.stringify(value))
    switch (new URL(url).pathname) {
      case '/api/v2/pins':
        return json({ code: 'XYZ4', id: 7, expiresIn: options.expired ? 1 : 300 })
      case '/api/v2/pins/7':
        return json({ authToken: polls++ === 0 ? null : 'cloud-token' })
      case '/api/v2/user':
        return json({ id: 17, username: 'Sam' })
      case '/api/v2/resources':
        return json([{
          name: 'Den', clientIdentifier: 'machine', provides: 'server', accessToken: 'server-key', owned: true,
          connections: [{ uri: address + '/' }, { uri: 'https://user:secret@wrong.test' }, { uri: 'https://second.example.com' }],
        }])
      case '/plex/':
        return json({ MediaContainer: { machineIdentifier: 'machine', friendlyName: 'Den', version: '1' } })
      case '/plex/library/sections':
        return json({ MediaContainer: { Directory: [
          { key: '3', type: 'artist', title: 'Music' },
          { key: '8', type: 'artist', title: 'Classics' },
          { key: '4', type: 'movie', title: 'Videos' },
        ] } })
      default:
        return new Response(null, { status: 404 })
    }
  })
  return calls
}

const click = async (name: string | RegExp) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const select = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(3000) })

function showLogin() {
  const connected = vi.fn()
  render(<ExternalLoginView onConnected={connected} onBack={vi.fn()} />)
  return connected
}

beforeAll(async () => { await claimTabDevice() })

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

describe('Plex sign-in', () => {
  it('keeps credentials separate when switching servers or sign-in methods', () => {
    showLogin()
    change('Password', 'secret')
    select('API key')
    expect(screen.getByLabelText('API key')).toHaveValue('')
    change('API key', 'some-key')
    select('Plex')
    expect(screen.getByLabelText('Plex token')).toHaveValue('')
    change('Plex token', 'server-key')
    select('Emby')
    expect(screen.getByLabelText('Password')).toHaveValue('')
  })

  it.each(['server-key', ''])('connects directly with "%s" and requires a music library choice', async token => {
    const calls = plexServer()
    const connected = showLogin()
    select('Plex')
    expect(screen.queryByLabelText('Username')).toBeNull()
    change('Server address', address + '/')
    change('Plex token', ' ' + token + ' ')
    await click('Connect')
    expect(await screen.findByRole('button', { name: 'Classics' })).toBeInTheDocument()
    expect(calls).toEqual([
      { url: address + '/', token: token || null },
      { url: address + '/library/sections', token: token || null },
    ])
    expect(connected).not.toHaveBeenCalled()
    expect(screen.queryByText('Videos')).toBeNull()
    expect(screen.queryByText('All music folders')).toBeNull()
    await click('Classics')
    expect(connected).toHaveBeenCalledWith(address, {
      account: expect.objectContaining({ kind: 'plex', libraryId: '8' }), token: 'plex:' + token,
    })
  })

  it('polls for approval and sends the server token only to the chosen connection', async () => {
    vi.useFakeTimers()
    const calls = plexServer()
    const connected = showLogin()
    select('Plex')
    await click('Link with Plex')
    expect(screen.getByLabelText('Plex link code')).toHaveValue('XYZ4')
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://plex.tv/link')
    await poll()
    expect(screen.getByText('Waiting for approval')).toBeInTheDocument()
    await poll()
    expect(screen.queryByText(/wrong\.test/)).toBeNull()
    expect(screen.getByText('https://second.example.com')).toBeInTheDocument()
    expect(calls.every(call => new URL(call.url).origin === 'https://plex.tv')).toBe(true)
    expect(calls.map(call => call.token)).toEqual([null, null, null, 'cloud-token', 'cloud-token'])
    await click(/media\.example\.com/)
    expect(calls.slice(5)).toEqual([
      { url: address + '/', token: 'server-key' },
      { url: address + '/library/sections', token: 'server-key' },
    ])
    await click('Music')
    expect(connected).toHaveBeenCalledWith(address, {
      account: expect.objectContaining({ username: 'Sam', libraryId: '3', canDownload: true }),
      token: 'plex:server-key',
    })
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/cloud-token|server-key/)
  })

  it('stops after cancellation and after a code expires', async () => {
    vi.useFakeTimers()
    const calls = plexServer({ expired: true })
    showLogin()
    select('Plex')
    await click('Link with Plex')
    await poll()
    expect(screen.getByText(/code expired/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Plex link code')).toBeNull()
    await click('Back')
    await click('Link with Plex')
    await click('Back')
    await poll()
    expect(calls.map(call => call.url)).toEqual(Array(2).fill('https://plex.tv/api/v2/pins'))
    expect(screen.getByLabelText('Plex token')).toBeInTheDocument()
  })

  it('can cancel a stalled connection and try a different address with the same code', async () => {
    vi.useFakeTimers()
    const onCancel = vi.fn()
    const calls = plexServer({ onCancel })
    const connected = showLogin()
    select('Plex')
    await click('Link with Plex')
    await poll()
    await poll()
    await click(/second\.example\.com/)
    await click('Cancel connection')
    expect(onCancel).toHaveBeenCalledOnce()
    await click(/media\.example\.com/)
    await click('Classics')
    expect(connected).toHaveBeenCalledOnce()
    expect(calls.filter(call => call.url.endsWith('/pins'))).toHaveLength(1)
  })
})
