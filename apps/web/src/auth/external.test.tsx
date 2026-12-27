import { ApiError } from '@squirmy/client-core'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { useLocation } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { useExternalActions, useExternalSession } from '@/auth/external'
import { ExternalLoginView } from '@/components/auth/ExternalLoginView'
import { apiArtUrl } from '@/lib/artwork'
import { claimTabDevice } from '@/lib/device'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname + location.search}</output>
}

function ExternalHarness() {
  const { connect } = useExternalActions()
  const session = useExternalSession()
  const [open, setOpen] = useState(false)
  if (!session && open) {
    return (
      <ExternalLoginView
        onConnected={(baseUrl, auth) => {
          setOpen(false)
          void connect(baseUrl, auth)
        }}
        onBack={() => setOpen(false)}
      />
    )
  }
  return (
    <>
      <AppRoutes />
      {!session && <button type="button" onClick={() => setOpen(true)}>Connect external server</button>}
    </>
  )
}

const app = <><ExternalHarness /><Where /></>
const where = () => screen.getByTestId('where').textContent

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function createSubsonicFetch(options: { downloadRole?: boolean; folders?: { id: number; name: string }[]; playlist?: boolean } = {}) {
  const { downloadRole = true, folders = [{ id: 1, name: 'Main Music' }, { id: 2, name: 'Vinyl Rips' }] } = options
  const calls: { url: string; method: string }[] = []
  const album = {
    id: 'alb-1',
    name: 'Blue Hour',
    artist: 'Mira Vale',
    artistId: 'art-1',
    coverArt: 'cov-1',
    songCount: 1,
    duration: 210,
    year: 2024,
    genre: 'Ambient',
    starred: undefined as string | undefined,
  }
  const song = {
    id: 'trk-1',
    title: 'Night Swimming',
    album: 'Blue Hour',
    albumId: 'alb-1',
    artist: 'Mira Vale',
    artistId: 'art-1',
    coverArt: 'cov-1',
    duration: 210,
    track: 1,
    discNumber: 1,
    bitRate: 900,
    suffix: 'flac',
    contentType: 'audio/flac',
    size: 4096,
    starred: undefined as string | undefined,
  }
  const artist = { id: 'art-1', name: 'Mira Vale', albumCount: 1, coverArt: 'cov-1' }
  const playlist = { id: 'p-1', name: 'Original Order', owner: 'listener' }
  const entries = [song, { ...song, id: 'trk-2', title: 'Keep Me' }, { ...song, id: 'trk-3', title: 'One More' }]

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, method: init?.method ?? 'GET' })
    const parsed = new URL(url)
    const endpoint = (parsed.pathname.split('/').pop() ?? '').replace(/\.view$/i, '')
    const ok = (payload: Record<string, unknown> = {}) =>
      jsonResponse({
        'subsonic-response': {
          status: 'ok',
          version: '1.16.1',
          type: 'Navidrome',
          serverVersion: '0.53.0',
          openSubsonic: true,
          ...payload,
        },
      })

    switch (endpoint) {
      case 'ping':
        return ok()
      case 'tokenInfo':
        return ok({ tokenInfo: { username: 'listener' } })
      case 'getOpenSubsonicExtensions':
        return ok({ openSubsonicExtensions: [{ name: 'apiKeyAuthentication', versions: [1] }, { name: 'songLyrics', versions: [1] }] })
      case 'getUser':
        return ok({ user: { username: 'listener', downloadRole, scrobblingEnabled: true } })
      case 'getMusicFolders':
        return ok({ musicFolders: { musicFolder: folders } })
      case 'getAlbumList2':
        return ok({ albumList2: { album: [album] } })
      case 'getRandomSongs':
        return ok({ randomSongs: { song: [song] } })
      case 'getPlaylists':
        return ok({ playlists: { playlist: options.playlist ? [{ ...playlist, songCount: entries.length }] : [] } })
      case 'getPlaylist':
        return ok({ playlist: { ...playlist, songCount: entries.length, entry: entries } })
      case 'updatePlaylist':
        for (const index of parsed.searchParams.getAll('songIndexToRemove')) entries.splice(Number(index), 1)
        return ok()
      case 'getStarred2':
        return ok({ starred2: { song: song.starred ? [song] : [], album: album.starred ? [album] : [], artist: [] } })
      case 'getArtists':
        return ok({ artists: { index: [{ name: 'M', artist: [artist] }] } })
      case 'getArtist':
        return ok({ artist: { ...artist, album: [album] } })
      case 'getArtistInfo2':
        return ok({ artistInfo2: { biography: 'Ambient producer.', similarArtist: [] } })
      case 'getAlbum':
        return ok({ album: { ...album, song: [song] } })
      case 'getAlbumInfo2':
        return ok({ albumInfo2: { notes: 'Recorded in winter.' } })
      case 'getSong':
        return ok({ song })
      case 'getLyricsBySongId':
        return ok({
          lyricsList: {
            structuredLyrics: [{
              lang: 'en',
              synced: true,
              line: [{ start: 1000, value: 'Water under moonlight' }],
            }],
          },
        })
      case 'getGenres':
        return ok({ genres: { genre: [{ value: 'Ambient', albumCount: 1 }] } })
      case 'search3':
        return ok({ searchResult3: { artist: [artist], album: [album], song: [song] } })
      case 'getSimilarSongs2':
        return ok({ similarSongs2: { song: [song] } })
      case 'star':
        song.starred = '2026-01-01T00:00:00Z'
        return ok()
      case 'unstar':
        song.starred = undefined
        return ok()
      case 'scrobble':
        return ok()
      default:
        return ok()
    }
  })

  return { mockFetch, calls }
}

function createMediaBrowserFetch(kind: 'jellyfin' | 'emby') {
  const emby = kind === 'emby'
  const calls: { url: string; method: string; headers: Headers }[] = []
  let expired = false
  const albumItem = {
    Id: 'jf-alb-1',
    Name: 'Glass Lake',
    Type: 'MusicAlbum',
    AlbumArtist: 'North Index',
    AlbumArtists: [{ Id: 'jf-art-1', Name: 'North Index' }],
    Artists: ['North Index'],
    ArtistItems: [{ Id: 'jf-art-1', Name: 'North Index' }],
    ProductionYear: 2023,
    RunTimeTicks: 2_000_000_000,
    ChildCount: 1,
    ImageTags: { Primary: 'tag-alb-1' },
    UserData: { IsFavorite: false },
  }
  const songItem = {
    Id: 'jf-trk-1',
    Name: 'Still Water',
    Type: 'Audio',
    AlbumId: 'jf-alb-1',
    Album: 'Glass Lake',
    AlbumArtist: 'North Index',
    AlbumArtists: [{ Id: 'jf-art-1', Name: 'North Index' }],
    Artists: ['North Index'],
    ArtistItems: [{ Id: 'jf-art-1', Name: 'North Index' }],
    IndexNumber: 1,
    ParentIndexNumber: 1,
    RunTimeTicks: 2_000_000_000,
    ProductionYear: 2023,
    MediaSources: [{ Id: 'jf-trk-1', Container: 'flac', Bitrate: 800000, Size: 5 }],
    ImageTags: { Primary: 'tag-alb-1' },
    UserData: { IsFavorite: false },
  }

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init?.headers)
    calls.push({ url, method: init?.method ?? 'GET', headers })
    const parsed = new URL(url)
    const path = emby ? parsed.pathname.replace(/^\/proxy\/emby/, '') : parsed.pathname

    if (path === '/Users/AuthenticateByName') {
      return jsonResponse({
        AccessToken: 'jf-secret-token',
        ServerId: 'jf-server-1',
        User: { Id: 'jf-user-1', Name: 'Sam', Policy: { EnableContentDownloading: !emby } },
      })
    }
    if (path === '/System/Info/Public') {
      return jsonResponse({ Id: 'jf-server-1', ServerName: emby ? 'Home Emby' : 'Home Jellyfin', Version: emby ? '4.9.1' : '10.10.0' })
    }
    if (path === (emby ? '/Users/jf-user-1/Views' : '/UserViews')) {
      return jsonResponse({
        Items: [
          { Id: 'lib-1', Name: 'Music', CollectionType: 'music' },
          { Id: 'lib-2', Name: 'Soundtracks', CollectionType: 'music' },
        ],
      })
    }
    if (path === '/Sessions/Logout') {
      return new Response(null, { status: 204 })
    }
    if (expired && path === '/Items') {
      return new Response('Unauthorized', { status: 401 })
    }
    if (path === '/Items') {
      const types = parsed.searchParams.get('includeItemTypes') ?? ''
      if (types === 'MusicAlbum') {
        return jsonResponse({ Items: [albumItem], TotalRecordCount: 1 })
      }
      if (types === 'Audio') {
        return jsonResponse({ Items: [songItem], TotalRecordCount: 1 })
      }
      if (types === 'Playlist') {
        return jsonResponse({ Items: [], TotalRecordCount: 0 })
      }
      return jsonResponse({ Items: [], TotalRecordCount: 0 })
    }
    if (path === (emby ? '/Users/jf-user-1/Items/jf-alb-1' : '/Items/jf-alb-1')) {
      return jsonResponse(albumItem)
    }
    if (path === '/MusicGenres') {
      return jsonResponse({ Items: [], TotalRecordCount: 0 })
    }
    return jsonResponse({ Items: [], TotalRecordCount: 0 })
  })

  return { mockFetch, calls, expire: () => { expired = true } }
}

beforeAll(async () => {
  await claimTabDevice()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

describe('external music servers', () => {
  it('does not offer other music servers on the web sign-in or unreachable screens', async () => {
    const login = renderWithApp(<AppRoutes />, '/login', fakeServices({ user: null }).services)
    expect(await screen.findByRole('heading', { name: 'Sign in to Squirmy' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Other music servers' })).toBeNull()
    login.unmount()

    const { services, api } = fakeServices({ user: null })
    api.auth.setupStatus.mockRejectedValue(new ApiError(0, 'unreachable', 'Squirmy server unavailable'))
    renderWithApp(<AppRoutes />, '/', services)
    expect(await screen.findByRole('heading', { name: 'Can’t reach the server' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Other music servers' })).toBeNull()
  })

  it('removes a multi-selection in a single Subsonic update against the original positions', async () => {
    const { mockFetch, calls } = createSubsonicFetch({ playlist: true, folders: [{ id: 1, name: 'Main' }] })
    vi.stubGlobal('fetch', mockFetch)
    renderWithApp(app, '/login', fakeServices({ user: null }).services)
    await userEvent.click(await screen.findByRole('button', { name: 'Connect external server' }))
    await userEvent.type(await screen.findByLabelText('Server address'), 'https://music.example.com')
    await userEvent.type(screen.getByLabelText('Username'), 'listener')
    await userEvent.type(screen.getByLabelText('Password'), 'test')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await userEvent.click((await screen.findAllByRole('link', { name: /Original Order/ }))[0]!)
    for (const title of ['Night Swimming', 'One More']) {
      const button = await screen.findByRole('button', { name: 'More options for ' + title })
      fireEvent.click(button.closest('li')!.querySelector('.grid')!, { ctrlKey: true })
    }
    const toolbar = screen.getByRole('toolbar', { name: 'Selected songs' })
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Remove from playlist' }))
    const updates = () => calls.filter(call => call.url.includes('/updatePlaylist'))
    await waitFor(() => expect(updates()).toHaveLength(1))
    expect(new URL(updates()[0]!.url).searchParams.getAll('songIndexToRemove')).toEqual(['2', '0'])
    expect(await screen.findByRole('button', { name: 'More options for Keep Me' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More options for One More' })).toBeNull()
  })

  it('connects to an OpenSubsonic server, browses, plays locally with lyrics, hides unsupported controls, keeps tokens out of storage, and signs out cleanly', async () => {
    const { mockFetch, calls } = createSubsonicFetch()
    vi.stubGlobal('fetch', mockFetch)
    const { services } = fakeServices({ user: null })
    const createSocket = vi.fn(services.createSocket)
    renderWithApp(app, '/login', { ...services, createSocket })

    // Open direct external login through the external login view.
    await userEvent.click(await screen.findByRole('button', { name: 'Connect external server' }))
    expect(await screen.findByRole('heading', { name: 'Other music servers' })).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Server address'), 'https://navidrome.example.com/music/rest/')
    await userEvent.type(screen.getByLabelText('Username'), 'listener')
    await userEvent.type(screen.getByLabelText('Password'), 'super-secret-pass')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))

    // Multi-folder server offers the library picker.
    expect(await screen.findByRole('heading', { name: 'Choose a music library' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All music folders' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Main Music' }))

    // Lands on Home backed by the OpenSubsonic client, without opening any Squirmy socket.
    await waitFor(() => expect(where()).toBe('/'))
    expect((await screen.findAllByText('Blue Hour')).length).toBeGreaterThan(0)
    expect(createSocket).not.toHaveBeenCalled()
    expect(screen.queryByText(/Reconnecting to the server/)).toBeNull()

    // Sidebar and PlayerBar omit Squirmy-only controls (Devices, Listen together, Add music, Mix creation).
    expect(screen.queryByRole('button', { name: 'Devices' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Listen together/i })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Add music' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New playlist or mix' })).toBeNull()
    expect(screen.getByRole('button', { name: 'New playlist' })).toBeInTheDocument()

    // External artwork resolver is installed for UUIDv8 external artwork IDs.
    await userEvent.click(screen.getAllByRole('link', { name: /Blue Hour/i })[0]!)
    expect(await screen.findByRole('heading', { name: 'Blue Hour' })).toBeInTheDocument()
    expect(await screen.findByText('Night Swimming')).toBeInTheDocument()

    // Track menu omits Block song / Block artist while keeping Download file.
    await userEvent.click(screen.getByRole('button', { name: 'More options for Night Swimming' }))
    expect(await screen.findByRole('menuitem', { name: 'Download file' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Block song' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Block artist' })).toBeNull()
    await userEvent.keyboard('{Escape}')

    // Play song locally through LocalSessionTransport and open Lyrics.
    await userEvent.click(screen.getByRole('button', { name: 'Play Night Swimming' }))
    const player = screen.getByRole('region', { name: 'Player' })
    expect(await within(player).findByText('Night Swimming')).toBeInTheDocument()
    await userEvent.click(within(player).getByRole('button', { name: 'Lyrics' }))
    expect(await screen.findByText('Water under moonlight')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Close Now Playing' }))

    // Library hides Mixes chip; Search hides Lyrics/Credits chips and facet controls.
    await userEvent.click(screen.getByRole('link', { name: 'Library' }))
    await waitFor(() => expect(where()).toBe('/library'))
    expect(screen.queryByRole('link', { name: 'Mixes' })).toBeNull()

    await userEvent.click(screen.getByRole('link', { name: 'Search' }))
    const searchInput = await screen.findByRole('searchbox', { name: 'Search' })
    await userEvent.type(searchInput, 'blue')
    const searchFilters = await screen.findByRole('group', { name: 'Show' })
    expect(within(searchFilters).getByRole('button', { name: 'Songs' })).toBeInTheDocument()
    expect(within(searchFilters).queryByRole('button', { name: 'Lyrics' })).toBeNull()
    expect(within(searchFilters).queryByRole('button', { name: 'Credits' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Filter music' })).toBeNull()

    // Settings exposes only supported external sections and hides Squirmy-only sections/controls.
    await userEvent.click(screen.getByRole('button', { name: /Account,/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /Settings/ }))
    const settingsNav = await screen.findByRole('navigation', { name: 'Settings sections' })
    expect(within(settingsNav).getByRole('button', { name: 'Playback' })).toBeInTheDocument()
    expect(within(settingsNav).getByRole('button', { name: 'Library' })).toBeInTheDocument()
    expect(within(settingsNav).getByRole('button', { name: 'Downloads' })).toBeInTheDocument()
    expect(within(settingsNav).getByRole('button', { name: 'Account' })).toBeInTheDocument()
    expect(within(settingsNav).getByRole('button', { name: 'About' })).toBeInTheDocument()
    expect(within(settingsNav).queryByRole('button', { name: 'Security' })).toBeNull()
    expect(within(settingsNav).queryByRole('button', { name: 'App passwords' })).toBeNull()
    expect(within(settingsNav).queryByRole('button', { name: 'Scrobbling' })).toBeNull()
    expect(within(settingsNav).queryByRole('button', { name: 'Webhooks' })).toBeNull()
    expect(screen.queryByLabelText('This browser’s name')).toBeNull()

    // Account section shows OpenSubsonic server details without Change password / Delete account.
    await userEvent.click(within(settingsNav).getByRole('button', { name: 'Account' }))
    expect(screen.getByText('OpenSubsonic')).toBeInTheDocument()
    expect(screen.getByText('https://navidrome.example.com/music')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Change password' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Delete account/ })).toBeNull()

    // Verify no password, token, or query-credentialed URL was persisted to web storage.
    const serializedStorage = JSON.stringify({ ...localStorage, ...sessionStorage })
    expect(serializedStorage).not.toContain('super-secret-pass')
    expect(serializedStorage).not.toContain('apiKey')
    expect(serializedStorage).not.toContain('navidrome.example.com')

    // Every request went to the normalized base URL (/music/rest/..., not /music/rest/rest/...).
    expect(calls.every(call => !call.url.includes('/rest/rest/'))).toBe(true)

    // Log out cleanly back to Squirmy login and verify external artwork resolver was removed.
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }))
    expect(await screen.findByRole('heading', { name: 'Sign in to Squirmy' })).toBeInTheDocument()
    expect(apiArtUrl({ id: '00000000-0000-8000-8000-000000000001', color: '#000000', thumbhash: null }, 300)).toBe('')
  }, 30_000)

  it('supports OpenSubsonic API key login and hides download options when downloadRole is false', async () => {
    const { mockFetch, calls } = createSubsonicFetch({ downloadRole: false, folders: [{ id: 1, name: 'Main' }] })
    vi.stubGlobal('fetch', mockFetch)
    const { services } = fakeServices({ user: null })
    renderWithApp(app, '/login?next=%2Fadmin%2Fusers', services)

    await userEvent.click(await screen.findByRole('button', { name: 'Connect external server' }))
    await userEvent.type(await screen.findByLabelText('Server address'), 'https://subsonic.example.com')
    await userEvent.click(screen.getByRole('radio', { name: 'API key' }))
    await userEvent.type(screen.getByLabelText('API key'), 'my-api-key-123')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))

    // Squirmy-only `next` targets (/admin/users) redirect safely to `/` for external accounts.
    await waitFor(() => expect(where()).toBe('/'))
    expect((await screen.findAllByText('Blue Hour')).length).toBeGreaterThan(0)
    expect(calls.some(call => call.url.includes('apiKey=my-api-key-123'))).toBe(true)

    await userEvent.click(screen.getAllByRole('link', { name: /Blue Hour/i })[0]!)
    expect(await screen.findByText('Night Swimming')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'More options for Night Swimming' }))
    expect(await screen.findByRole('menuitem', { name: 'Play next' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Download file' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Download for offline' })).toBeNull()

    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('my-api-key-123')
  })

  it('connects to Jellyfin, logs out on picker cancel, redirects unsupported routes, and handles 401 expiry', async () => {
    const { mockFetch, calls, expire } = createMediaBrowserFetch('jellyfin')
    vi.stubGlobal('fetch', mockFetch)
    const { services } = fakeServices({ user: null })
    const { queryClient } = renderWithApp(app, '/login', services)

    await userEvent.click(await screen.findByRole('button', { name: 'Connect external server' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Jellyfin' }))
    await userEvent.type(screen.getByLabelText('Server address'), 'https://jellyfin.example.com')
    await userEvent.type(screen.getByLabelText('Username'), 'Sam')
    await userEvent.type(screen.getByLabelText('Password'), 'jf-pass')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))

    // Backing out of the Jellyfin library picker calls /Sessions/Logout.
    expect(await screen.findByRole('heading', { name: 'Choose a music library' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(calls.some(call => call.url === 'https://jellyfin.example.com/Sessions/Logout' && call.method === 'POST')).toBe(true))

    // Connect again and pick a library.
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Music' }))

    await waitFor(() => expect(where()).toBe('/'))
    expect((await screen.findAllByText('Glass Lake')).length).toBeGreaterThan(0)

    // Jellyfin Settings omits the Library section (no star ratings support).
    await userEvent.click(screen.getByRole('button', { name: /Account,/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /Settings/ }))
    const nav = await screen.findByRole('navigation', { name: 'Settings sections' })
    expect(within(nav).queryByRole('button', { name: 'Library' })).toBeNull()
    expect(within(nav).getByRole('button', { name: 'Playback' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    // A 401 from Jellyfin ends the session cleanly.
    expire()
    // Clear any prefetched library list (`usePrefetchStartPages` runs at 1500 ms) so clicking
    // Library always issues a live request against the expired Jellyfin token.
    queryClient.removeQueries({ queryKey: ['library'] })
    await userEvent.click(screen.getByRole('link', { name: 'Library' }))
    expect(await screen.findByRole('heading', { name: 'Sign in to Squirmy' })).toBeInTheDocument()
    expect(screen.getByText(/session ended/i)).toBeInTheDocument()

    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('jf-secret-token')
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('jf-pass')
  }, 30_000)

  it('connects to passwordless Emby through a proxy and respects download and playlist permissions', async () => {
    const { mockFetch, calls } = createMediaBrowserFetch('emby')
    vi.stubGlobal('fetch', mockFetch)
    renderWithApp(app, '/login', fakeServices({ user: null }).services)
    await userEvent.click(await screen.findByRole('button', { name: 'Connect external server' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Emby' }))
    await userEvent.type(screen.getByLabelText('Server address'), 'https://emby.example.com/proxy/')
    await userEvent.type(screen.getByLabelText('Username'), 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }))
    const logout = calls.find(call => call.url.endsWith('/Sessions/Logout'))
    expect(logout?.headers.get('Authorization')).toContain('Token="jf-secret-token"')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Soundtracks' }))
    expect((await screen.findAllByText('Glass Lake')).length).toBeGreaterThan(0)
    expect(calls.some(call => call.url.includes('parentId=lib-2'))).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'New playlist' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'New playlist' }))
    expect(dialog.getByLabelText('Name')).toBeInTheDocument()
    expect(dialog.getByLabelText('Description')).toBeInTheDocument()
    expect(dialog.queryByRole('switch')).toBeNull()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getAllByRole('link', { name: /Glass Lake/i })[0]!)
    await userEvent.click(await screen.findByRole('button', { name: 'More options for Still Water' }))
    expect(await screen.findByRole('menuitem', { name: 'Play next' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Download/ })).toBeNull()
    expect(calls.every(call => call.url.startsWith('https://emby.example.com/proxy/emby/'))).toBe(true)
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('jf-secret-token')
  })

  it('keeps Plex hearts and star ratings in sync on album tracks', async () => {
    const album = { type: 'album', title: 'Reflections', ratingKey: '20', parentRatingKey: '10', parentTitle: 'Mira', leafCount: 1 }
    const song = { type: 'track', title: 'Ripples', ratingKey: '21', parentRatingKey: '20', duration: 180000, userRating: 0 }
    const ratings: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { pathname, searchParams } = new URL(url)
      const container = (data: unknown) => jsonResponse({ MediaContainer: data })
      if (pathname === '/') return container({ machineIdentifier: 'server', friendlyName: 'Music', allowSync: true })
      if (pathname === '/library/sections') return container({ Directory: [{ type: 'artist', title: 'Music', key: '4' }] })
      if (pathname === '/library/sections/4/all' && searchParams.get('type') === '9' &&
          !searchParams.has('userRating>') && !searchParams.has('album.id!')) return container({ Metadata: [album] })
      if (pathname === '/library/metadata/20') return container({ Metadata: [album] })
      if (pathname === '/library/metadata/20/children') return container({ Metadata: [song] })
      if (pathname === '/:/rate' && init.method === 'PUT' && searchParams.get('key') === '21') {
        const value = searchParams.get('rating')!
        song.userRating = Number(value)
        ratings.push(value)
      }
      return container({ Metadata: [] })
    })
    renderWithApp(app, '/login', fakeServices({ user: null }).services)
    await userEvent.click(await screen.findByRole('button', { name: 'Connect external server' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Plex' }))
    await userEvent.type(screen.getByLabelText('Server address'), 'https://plex.example.com')
    await userEvent.type(screen.getByLabelText('Plex token'), 'media-key')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await userEvent.click(await screen.findByRole('button', { name: 'New playlist' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'New playlist' }))
    expect(dialog.getByLabelText('Description')).toBeInTheDocument()
    expect(dialog.queryByRole('switch')).toBeNull()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /Account,/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /Settings/ }))
    const nav = await screen.findByRole('navigation', { name: 'Settings sections' })
    await userEvent.click(within(nav).getByRole('button', { name: 'Library' }))
    await userEvent.click(await screen.findByRole('switch', { name: 'Show star ratings' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click((await screen.findAllByRole('link', { name: /Reflections/ }))[0]!)
    const menu = async () => userEvent.click(await screen.findByRole('button', { name: 'More options for Ripples' }))
    const choose = async (name: string) => userEvent.click(await screen.findByRole('menuitem', { name }))
    await menu()
    expect(await screen.findByRole('menuitem', { name: 'Download file' })).toBeInTheDocument()
    await choose('Rating')
    await choose('4 stars')
    await menu()
    await choose('Remove from library')
    await menu()
    expect(await screen.findByRole('menuitem', { name: 'Rating' })).toBeInTheDocument()
    await choose('Save to library')
    await menu()
    expect(await screen.findByRole('menuitem', { name: 'Rating: 5 stars' })).toBeInTheDocument()
    expect(ratings).toEqual(['8', '-1', '10'])
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('media-key')
  })
})
