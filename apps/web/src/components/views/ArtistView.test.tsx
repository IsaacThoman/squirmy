import type { ArtistDetail } from '@squirmy/contracts'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { album, artistDetail, summary } from '@/fixtures/catalog'
import { currentUser } from '@/fixtures/server'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

const id = '00000000-0000-4000-8100-000000000001'

const blueHour = summary(album('blue-hour'))
const lowTide = summary(album('low-tide'))
const paperMoons = summary(album('paper-moons'))
// A record of another artist's that credits this one.
const slowMotion = summary(album('slow-motion'))

type Fake = ReturnType<typeof fakeServices>

async function renderPage(
  edit: (artist: ArtistDetail) => ArtistDetail,
  { requester = true, route = `/artist/${id}`, setup }: { requester?: boolean; route?: string; setup?: (fake: Fake) => void } = {},
) {
  const fake = fakeServices({ user: requester ? currentUser : { ...currentUser, role: 'member', canAcquire: false } })
  fake.api.catalog.artist.mockResolvedValue(edit(artistDetail(id)!))
  setup?.(fake)
  const rendered = renderWithApp(<AppRoutes />, route, fake.services)
  return { fake, ...rendered }
}

describe('artist sections', () => {
  it('switches personal lists without falling back to top songs when there are no likes', async () => {
    const tracks = album('blue-hour').discs[0].tracks.slice(0, 2).reverse()
    const { fake } = await renderPage(artist => artist, {
      setup: ({ api }) => api.catalog.artistSongs.mockImplementation(async (_, kind) => ({ tracks: kind === 'liked' ? [] : tracks })),
    })
    await userEvent.click(await screen.findByRole('button', { name: 'Top songs' }))
    expect(fake.api.catalog.artistSongs).not.toHaveBeenCalled()
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Liked songs' }))
    expect(await screen.findByText('You haven’t liked any songs by this artist yet.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Top songs' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Liked songs' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Most listened' }))
    const list = await screen.findByRole('list', { name: 'Most listened' })
    await userEvent.click(within(list).getByRole('button', { name: `Play ${tracks[0].title}` }))
    await waitFor(() => expect(fake.socket.session.current?.trackId).toBe(tracks[0].id))
  })

  it.each([['top', 'Top songs'], ['most-listened', 'Most listened'], ['liked', 'Liked songs']])('opens and saves the full %s list in order', async (kind, title) => {
    const tracks = album('blue-hour').discs.flatMap(disc => disc.tracks).reverse()
    const add = vi.fn(async () => ({}))
    const { fake } = await renderPage(artist => ({ ...artist, topTracks: tracks }), {
      setup: ({ api }) => {
        api.catalog.artistSongs.mockResolvedValue({ tracks })
        Object.assign(api.userdata, { addPlaylistItems: add })
      },
    })
    if (kind !== 'top') {
      await userEvent.click(await screen.findByRole('button', { name: 'Top songs' }))
      await userEvent.click(await screen.findByRole('menuitemradio', { name: title }))
    }
    const section = await screen.findByRole('region', { name: title })
    const seeAll = await within(section).findByRole('link', { name: 'See all' })
    expect(within(section).queryByText(tracks[5].title)).toBeNull()
    await userEvent.click(seeAll)
    await screen.findByRole('heading', { level: 1, name: title })
    if (kind !== 'top') expect(fake.api.catalog.artistSongs).toHaveBeenCalledWith(id, kind)
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Save as playlist' }))
    const dialog = await screen.findByRole('dialog', { name: 'New playlist' })
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Favorites')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(add).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      tracks: tracks.map(track => ({ trackId: track.id, albumId: track.album?.id ?? null })),
    })))
  })

  it('lists works a composer contributed to and plays from that section', async () => {
    const track = album('blue-hour').discs[0].tracks[0]
    const { fake } = await renderPage(artist => ({ ...artist, topTracks: [], composedOrProduced: [track] }))
    const list = await screen.findByRole('list', { name: 'Composed / Produced' })
    expect(screen.queryByRole('list', { name: 'Top songs' })).toBeNull()
    await userEvent.click(within(list).getByRole('button', { name: `Play ${track.title}` }))
    await waitFor(() => expect(fake.socket.session.current?.trackId).toBe(track.id))
  })

  it('shows each section as one row, with See all when it has more than it shows', async () => {
    await renderPage(artist => ({
      ...artist,
      sections: [
        { key: 'album', title: 'Albums', total: 30, items: [blueHour] },
        { key: 'single', title: 'Singles', total: 1, items: [lowTide] },
        { key: 'appears_on', title: 'Appears on', total: 1, items: [slowMotion] },
      ],
    }))
    const albums = await screen.findByRole('region', { name: 'Albums' })
    expect(within(albums).getByRole('link', { name: 'Blue Hour' })).toBeInTheDocument()
    expect(within(albums).getByRole('link', { name: 'See all' })).toHaveAttribute('href', `/artist/${id}/releases/album`)
    expect(within(screen.getByRole('region', { name: 'Singles' })).queryByRole('link', { name: 'See all' })).toBeNull()
    // Someone else's record says whose it is.
    const appearsOn = screen.getByRole('region', { name: 'Appears on' })
    expect(within(appearsOn).getByText('Lune Park · 2024')).toBeInTheDocument()
  })

  it('counts the releases the server reports, not the ones it sent', async () => {
    await renderPage(artist => ({ ...artist, releaseCount: 40, ownedReleaseCount: 12 }), { requester: false })
    expect(await screen.findByText('12 of 40 releases available')).toBeInTheDocument()
  })

  it('shows the disambiguation, so artists of one name can be told apart', async () => {
    await renderPage(artist => ({ ...artist, disambiguation: 'Dream pop singer from Oslo', releaseCount: 40, ownedReleaseCount: 40 }))
    expect(await screen.findByText('Dream pop singer from Oslo · 40 releases')).toBeInTheDocument()
  })

  it('says the discography is still loading while the server fills it in', async () => {
    await renderPage(artist => ({ ...artist, detailPending: true }))
    expect(await screen.findByText('Loading discography…')).toHaveAttribute('role', 'status')
  })

  it('says nothing about loading once the discography is in', async () => {
    await renderPage(artist => artist)
    await screen.findByRole('region', { name: 'Albums' })
    expect(screen.queryByText('Loading discography…')).toBeNull()
  })
})

describe('see all', () => {
  it('updates a mounted release’s Wantlist bookmark in both directions', async () => {
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(900)
    onTestFinished(() => height.mockRestore())
    const { fake } = await renderPage(artist => artist, {
      requester: false,
      route: `/artist/${id}/releases/album`,
      setup: ({ api }) => {
        api.catalog.artistReleases.mockResolvedValue({ items: [lowTide], nextCursor: null })
        api.userdata.wants.mockResolvedValue({ items: [], nextCursor: null })
      },
    })
    const add = await screen.findByRole('button', { name: 'Add Low Tide to Wantlist' })
    await userEvent.click(add)
    const remove = await screen.findByRole('button', { name: 'Remove Low Tide from Wantlist' })
    expect(remove).toBe(add)
    expect(remove).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(remove)
    expect(await screen.findByRole('button', { name: 'Add Low Tide to Wantlist' })).toHaveAttribute('aria-pressed', 'false')
    expect(fake.api.userdata.want).toHaveBeenCalledWith('album', lowTide.id)
    expect(fake.api.userdata.unwant).toHaveBeenCalledWith('album', lowTide.id)
  })

  it('pages one section as it scrolls and leads back to the artist', async () => {
    // jsdom lays nothing out; the grid renders the rows a window of this size shows.
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(900)
    onTestFinished(() => height.mockRestore())
    const { fake } = await renderPage(artist => ({ ...artist, sections: [{ key: 'album', title: 'Albums', total: 3, items: [blueHour] }] }), {
      route: `/artist/${id}/releases/album`,
      setup: fake => fake.api.catalog.artistReleases.mockImplementation(async (_artist: string, { cursor }: { section: string; cursor?: string }) => (
        cursor ? { items: [paperMoons], nextCursor: null } : { items: [blueHour, lowTide], nextCursor: 'next' }
      )),
    })
    expect(await screen.findByRole('heading', { level: 1, name: 'Mira Vale · Albums' })).toBeInTheDocument()
    expect(screen.getByText('3 releases')).toBeInTheDocument()
    const grid = await screen.findByRole('list', { name: 'Albums' })
    await waitFor(() => expect(within(grid).getByRole('link', { name: /^Paper Moons/ })).toBeInTheDocument())
    expect(within(grid).getByRole('link', { name: 'Blue Hour' })).toBeInTheDocument()
    expect(fake.api.catalog.artistReleases).toHaveBeenCalledWith(id, expect.objectContaining({ section: 'album', cursor: 'next' }))

    await userEvent.click(screen.getByRole('link', { name: 'Mira Vale' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Mira Vale' })).toBeInTheDocument()
  })

  it('opens from the artist page', async () => {
    await renderPage(artist => ({ ...artist, sections: [{ key: 'album', title: 'Albums', total: 30, items: [blueHour] }] }))
    await userEvent.click(within(await screen.findByRole('region', { name: 'Albums' })).getByRole('link', { name: 'See all' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Mira Vale · Albums' })).toBeInTheDocument()
  })

  it('is nothing for a section the app does not know', async () => {
    await renderPage(artist => artist, { route: `/artist/${id}/releases/remix` })
    expect(await screen.findByText('Nothing here')).toBeInTheDocument()
  })
})

describe('the heart', () => {
  it('says beside the heart when the server refused to save the artist, and names them to screen readers', async () => {
    const fake = fakeServices()
    fake.api.catalog.artist.mockResolvedValue({ ...artistDetail(id)!, liked: false })
    fake.api.userdata.like.mockRejectedValueOnce(new Error('No'))
    renderWithApp(<AppRoutes />, `/artist/${id}`, fake.services)
    await userEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
    expect(fake.api.userdata.like).toHaveBeenCalledWith('artist', id)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Couldn’t save. Try again.')
    expect(screen.getByRole('button', { name: 'Save to library' })).toBeInTheDocument()
    expect(screen.getAllByRole('status').map(status => status.textContent)).toContain('Couldn’t save “Mira Vale” to your library. Try again.')
  })

  it('takes a refused save back out of the library, as well as the heart', async () => {
    const fake = fakeServices()
    fake.api.catalog.artist.mockResolvedValue({ ...artistDetail(id)!, liked: false, inLibrary: false })
    let refuse!: () => void
    fake.api.userdata.like.mockReturnValueOnce(new Promise<never>((_resolve, reject) => { refuse = () => reject(new Error('No')) }))
    renderWithApp(<AppRoutes />, `/artist/${id}`, fake.services)
    await userEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
    expect(await screen.findByText('Artist · In your library')).toBeInTheDocument()
    refuse()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Couldn’t save. Try again.')
    expect(screen.queryByText('Artist · In your library')).not.toBeInTheDocument()
  })

})

describe('the artist page', () => {
  it('lists the top songs, then the releases, and the biography last', async () => {
    await renderPage(artist => artist)
    await screen.findByRole('heading', { level: 1, name: 'Mira Vale' })
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map(heading => heading.textContent)
    expect(headings[0]).toBe('Top songs')
    expect(headings.at(-1)).toBe('About')
    expect(headings.length).toBeGreaterThan(2)
  })

  it('shows three lines of a long biography until More shows the rest', async () => {
    // jsdom lays nothing out: the clamped paragraph says it holds more than it shows.
    const clamped = (element: HTMLElement, height: number) => (element.classList.contains('line-clamp-3') ? height : 0)
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return clamped(this, 120) })
    const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return clamped(this, 60) })
    onTestFinished(() => {
      scroll.mockRestore()
      client.mockRestore()
    })
    await renderPage(artist => artist)
    const bio = await screen.findByText(artistDetail(id)!.bio!)
    expect(bio).toHaveClass('line-clamp-3')
    const more = screen.getByRole('button', { name: 'More' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(more)
    expect(bio).not.toHaveClass('line-clamp-3')
    expect(screen.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('offers no More for a biography three lines hold', async () => {
    await renderPage(artist => artist)
    expect(await screen.findByText(artistDetail(id)!.bio!)).toHaveClass('line-clamp-3')
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
  })

  it('gives the release cards the album page’s menu', async () => {
    renderWithApp(<AppRoutes />, `/artist/${id}`)
    await screen.findByRole('heading', { level: 1, name: 'Mira Vale' })
    await userEvent.click(screen.getAllByRole('button', { name: 'More options for Blue Hour' })[0]!)
    expect(await screen.findByRole('menuitem', { name: 'Remove from library' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Add to queue' })).toBeInTheDocument()
  })

  it('shows the blocked artist banner, grays out all music and releases, and unblocks on click', async () => {
    const contributed = album('slow-motion').discs[0].tracks[0]
    let blocked = true
    const { fake } = await renderPage(
      artist => ({
        ...artist,
        blocked: true,
        composedOrProduced: [contributed],
        sections: [
          { key: 'album', title: 'Albums', total: 1, items: [blueHour] },
          { key: 'appears_on', title: 'Appears on', total: 1, items: [slowMotion] },
        ],
      }),
      {
        setup: fake => {
          fake.api.auth.me.mockImplementation(async () => ({ ...currentUser, blockedArtistIds: blocked ? [id] : [] }))
          fake.api.catalog.artist.mockImplementation(async () => ({
            ...artistDetail(id)!,
            blocked,
            composedOrProduced: [contributed],
            sections: [
              { key: 'album', title: 'Albums', total: 1, items: [blueHour] },
              { key: 'appears_on', title: 'Appears on', total: 1, items: [slowMotion] },
            ],
          }))
          fake.api.userdata.unblockArtist.mockImplementation(async () => {
            blocked = false
            return { ok: true as const }
          })
        },
      },
    )
    await screen.findByRole('heading', { level: 1, name: 'Mira Vale' })
    // Prominent banner with Unblock button.
    expect(screen.getByText('You’ve blocked this artist')).toBeInTheDocument()

    // Every song (Top songs and Composed / Produced) is grayed out with no play button.
    const topSongs = screen.getByRole('list', { name: 'Top songs' })
    expect(within(topSongs).queryAllByRole('button', { name: /^Play / })).toHaveLength(0)
    expect(within(topSongs).getAllByTitle('Artist blocked').length).toBeGreaterThan(0)
    const composed = screen.getByRole('list', { name: 'Composed / Produced' })
    expect(within(composed).queryAllByRole('button', { name: /^Play / })).toHaveLength(0)
    expect(within(composed).getByTitle('Artist blocked')).toBeInTheDocument()

    // Every album (including Appears on) is grayed out with no play button.
    const albums = screen.getByRole('region', { name: 'Albums' })
    expect(within(albums).queryByRole('button', { name: 'Play Blue Hour' })).toBeNull()
    expect(within(albums).getByRole('link', { name: 'Blue Hour (Artist blocked)' })).toBeInTheDocument()
    const appearsOn = screen.getByRole('region', { name: 'Appears on' })
    expect(within(appearsOn).queryByRole('button', { name: 'Play Slow Motion' })).toBeNull()
    expect(within(appearsOn).getByRole('link', { name: 'Slow Motion (Artist blocked)' })).toBeInTheDocument()

    // Clicking Unblock artist restores the profile.
    await userEvent.click(screen.getByRole('button', { name: 'Unblock artist' }))
    await waitFor(() => expect(fake.api.userdata.unblockArtist).toHaveBeenCalledWith(id))
    await waitFor(() => expect(screen.queryByText('You’ve blocked this artist')).toBeNull())
  })

  it('lets a user block an artist from the profile menu', async () => {
    const { fake } = await renderPage(artist => artist)
    await screen.findByRole('heading', { level: 1, name: 'Mira Vale' })
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(await screen.findByRole('menuitem', { name: 'Similar songs' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Block artist' }))
    await waitFor(() => expect(fake.api.userdata.blockArtist).toHaveBeenCalledWith(id))
  })
})
