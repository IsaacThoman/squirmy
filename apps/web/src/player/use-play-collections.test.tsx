import { ApiError } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { AppRoutes } from '@/App'
import { setSignedInUser } from '@/auth/session'
import { album, libraryTracks, likedTracks, playlists, track } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

const blueHour = album('blue-hour')
const afterDark = playlists[0]!

function delayed() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function playFromSidebar(name: RegExp) {
  const list = await screen.findByRole('list', { name: 'Playlists' })
  fireEvent.contextMenu(await within(list).findByRole('link', { name }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Play' }))
}

async function startLikedSongs() {
  const { services, api, socket } = fakeServices()
  const page = delayed()
  api.userdata.likes
    .mockResolvedValueOnce({ items: [likedTracks[0]!], nextCursor: 'more' })
    .mockReturnValueOnce(page.wait.then(() => ({ items: likedTracks.slice(1), nextCursor: 'last' })))
  const { queryClient } = renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
  await playFromSidebar(/^Liked Songs 1/)
  expect(api.userdata.likes).toHaveBeenCalledWith('track', expect.objectContaining({ cursor: 'more' }))
  return { page, api, socket, queryClient }
}

describe('playing a collection that is still loading', () => {
  it('keeps a Home album from starting while a later sidebar playlist loads', async () => {
    const { services, api, socket } = fakeServices()
    const first = delayed()
    const second = delayed()
    api.catalog.album.mockReturnValueOnce(first.wait.then(() => blueHour))
    api.userdata.playlist.mockReturnValueOnce(second.wait.then(() => afterDark))
    const { queryClient } = renderWithApp(<AppRoutes />, '/', services)
    const rail = await screen.findByRole('region', { name: 'Recently played' })
    await userEvent.click(await within(rail).findByRole('button', { name: 'Play Blue Hour' }))
    expect(api.catalog.album).toHaveBeenCalledWith(blueHour.id)
    await playFromSidebar(/^After Dark/)
    expect(api.userdata.playlist).toHaveBeenCalledWith(afterDark.id)

    await act(async () => first.release())
    expect(queryClient.getQueryData(queryKeys.album(blueHour.id))).toEqual(blueHour)
    expect(socket.commands).toEqual([])
    await act(async () => second.release())
    expect(socket.session.context).toMatchObject({ type: 'playlist', id: afterDark.id })
  })

  it('lets the album start after leaving Home and adding a song to the queue', async () => {
    const { services, api, socket } = fakeServices()
    const pending = delayed()
    api.catalog.album.mockReturnValueOnce(pending.wait.then(() => blueHour))
    renderWithApp(<AppRoutes />, '/', services)
    const rail = await screen.findByRole('region', { name: 'Recently played' })
    await userEvent.click(await within(rail).findByRole('button', { name: 'Play Blue Hour' }))
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: /^Liked Songs/ })) })
    const rows = await screen.findByRole('list', { name: 'Liked Songs tracks' })
    await userEvent.click(await within(rows).findByRole('button', { name: 'More options for Night Swimming' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add to queue' }))
    expect(socket.commands.map(command => command.type)).toEqual(['enqueue'])
    await act(async () => pending.release())
    expect(socket.session.context).toMatchObject({ type: 'album', id: blueHour.id })
    expect(socket.session.manual[0]?.trackId).toBe(track('night-swimming').id)
  })

  it('drops a late server song after the listener leaves Songs and picks a playlist', async () => {
    const { services, api, socket } = fakeServices()
    const page = delayed()
    // Enough rows that the virtual list doesn't itself ask for page two.
    const items = Array.from({ length: 100 }, (_, i) => ({ ...libraryTracks[0]!, id: String(i), title: `Song ${i}` }))
    api.catalog.collectionTracks
      .mockResolvedValueOnce({ items, nextCursor: 'more' })
      .mockReturnValueOnce(page.wait.then(() => ({ items: libraryTracks, nextCursor: null })))
    renderWithApp(<AppRoutes />, '/collection?filter=songs', services)
    const songs = await screen.findByRole('list', { name: 'Songs' })
    await userEvent.click(await within(songs).findByRole('button', { name: 'Play Song 1' }))
    expect(api.catalog.collectionTracks).toHaveBeenCalledTimes(2)
    await userEvent.click(screen.getByRole('link', { name: 'Home' }))
    await playFromSidebar(/^After Dark/)
    expect(socket.session.context).toMatchObject({ type: 'playlist', id: afterDark.id })
    await act(async () => page.release())
    expect(socket.commands.map(command => command.type)).toEqual(['playTracks'])
  })

  it('stops paging Liked Songs once a row on another list starts playing', async () => {
    const { page, api, socket } = await startLikedSongs()
    await userEvent.click(await screen.findByRole('button', { name: 'Play Soft Signal' }))
    await waitFor(() => expect(socket.session.current?.trackId).toBe(track('soft-signal').id))
    await act(async () => page.release())
    expect(socket.session.current?.trackId).toBe(track('soft-signal').id)
    expect(api.userdata.likes).not.toHaveBeenCalledWith('track', expect.objectContaining({ cursor: 'last' }))
  })

  it('leaves the previous account’s paged list behind on sign-out', async () => {
    const { page, api, socket, queryClient } = await startLikedSongs()
    await act(async () => setSignedInUser(queryClient, null))
    await act(async () => page.release())
    expect(socket.commands).toEqual([])
    expect(api.userdata.likes).not.toHaveBeenCalledWith('track', expect.objectContaining({ cursor: 'last' }))
    expect(queryClient.getQueryData([...queryKeys.likes(), 'track'])).toBeUndefined()
  })

  it.each([true, false])('keeps a member’s picks independent and confined to their jam (still in jam %s)', async stillInJam => {
    const { services, api, socket } = fakeServices()
    const pending = delayed()
    api.userdata.playlist.mockReturnValueOnce(pending.wait.then(() => afterDark))
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await screen.findByRole('button', { name: 'Play Soft Signal' })
    act(() => socket.serverSet(session => ({
      ...session, jam: { id: 'abcdefghijklmnopqrstuv', role: 'member', hostUserId: 'host', queuePolicy: 'everyone', startedAt: 0, members: [] },
    })))
    await playFromSidebar(/^After Dark/)
    await playFromSidebar(/^First Light/)
    expect(socket.commands.map(command => command.type)).toEqual(['enqueue'])
    if (!stillInJam) act(() => socket.serverSet(session => ({ ...session, jam: undefined })))
    await act(async () => pending.release())
    expect(socket.commands.map(command => command.type)).toEqual(stillInJam ? ['enqueue', 'enqueue'] : ['enqueue'])
  })

  it('keeps a late playlist failure off the status line after a pause', async () => {
    const { services, api, socket } = fakeServices()
    const pending = delayed()
    api.userdata.playlist.mockImplementationOnce(async () => {
      await pending.wait
      throw new ApiError(404, 'not_found', 'Playlist removed.')
    })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await userEvent.click(await screen.findByRole('button', { name: 'Play Soft Signal' }))
    await playFromSidebar(/^After Dark/)
    expect(api.userdata.playlist).toHaveBeenCalledWith(afterDark.id)
    const player = within(screen.getByRole('region', { name: 'Player' }))
    await userEvent.click(player.getByRole('button', { name: 'Pause' }))
    await act(async () => pending.release())
    expect(socket.session.playing).toBe(false)
    expect(player.queryByText(/Couldn’t play/)).toBeNull()
  })
})
