import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { CurrentUserContext } from '@/auth/session'
import { allTracks, playlistDetail } from '@/fixtures/catalog'
import { currentUser } from '@/fixtures/server'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { LibraryProvider } from './LibraryProvider'
import { useLibraryCommands, type LibraryCommands } from './library-context'

it('refuses oversized additions before creating or changing a playlist and accepts exactly 1,000 songs', async () => {
  const { services, api } = fakeServices()
  const playlist = playlistDetail('00000000-0000-4000-8400-000000000001')!
  const addPlaylistItems = vi.fn(async () => playlist)
  Object.assign(api.userdata, { addPlaylistItems })
  let commands: LibraryCommands
  function CaptureCommands() {
    commands = useLibraryCommands()
    return null
  }
  renderWithApp(
    <CurrentUserContext value={currentUser}>
      <LibraryProvider><CaptureCommands /></LibraryProvider>
    </CurrentUserContext>, '/', services,
  )
  const tracks = Array.from({ length: 1001 }, (_, i) => ({ ...allTracks[0], id: `track-${i}` }))
  await act(async () => {
    await expect(commands.addToPlaylist(playlist, tracks)).rejects.toThrow('1,000')
    commands.newPlaylist(tracks)
  })
  const dialog = await screen.findByRole('dialog', { name: 'New playlist' })
  await userEvent.type(within(dialog).getByLabelText('Name'), 'Long set')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('1,000')
  expect(api.userdata.createPlaylist).not.toHaveBeenCalled()
  expect(addPlaylistItems).not.toHaveBeenCalled()

  await act(async () => { await commands.addToPlaylist(playlist, tracks.slice(1)) })
  expect(addPlaylistItems).toHaveBeenCalledWith(playlist.id, expect.objectContaining({
    tracks: tracks.slice(1).map(track => ({ trackId: track.id, albumId: track.album?.id ?? null })),
  }))
})
