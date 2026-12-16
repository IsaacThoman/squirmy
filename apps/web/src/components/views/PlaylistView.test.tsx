import type { PlaylistDetail, PlaylistItem } from '@squirmy/contracts'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { playlistSummaries, track } from '@/fixtures/catalog'
import { renderWithApp } from '@/test/render'
import { PlaylistView } from './PlaylistView'

const empty = playlistSummaries.find(playlist => playlist.name === 'Empty for now')!

/** A screen whose main pointer is a finger, or a mouse. */
function pointer(coarse: boolean) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: coarse && media === '(pointer: coarse)', addEventListener() {}, removeEventListener() {},
  }))
}

function makeItem(slug: string, itemId: string, title: string, artistCredit: string, addedAt: string): PlaylistItem {
  const base = track(slug)
  return { itemId, addedAt, track: { ...base, id: `track-${itemId}`, title, artistCredit } }
}

afterEach(() => vi.unstubAllGlobals())

describe('an empty playlist of your own', () => {
  it('says songs can be dragged onto it in the sidebar, with a mouse', async () => {
    pointer(false)
    renderWithApp(<AppRoutes />, `/playlist/${empty.id}`)
    expect(await screen.findByRole('heading', { name: 'This playlist is empty' })).toBeInTheDocument()
    expect(screen.getByText(/drag them onto the playlist in the sidebar/)).toBeInTheDocument()
  })

  it('points a finger at the song menu, which a touch screen has, rather than a drag it lacks', async () => {
    pointer(true)
    renderWithApp(<AppRoutes />, `/playlist/${empty.id}`)
    expect(await screen.findByRole('heading', { name: 'This playlist is empty' })).toBeInTheDocument()
    expect(screen.getByText(/open a song’s menu and choose Add to playlist/)).toBeInTheDocument()
    expect(screen.queryByText(/drag/i)).toBeNull()
  })
})

describe('PlaylistView filtering, sorting, and drag semantics', () => {
  it('preserves displayed order, drag reorder, play, and filtered empty state across repeated typing', async () => {
    const items = [
      makeItem('amber', 'item-0', 'Zebra', 'The Kites', '2026-01-01T00:00:00.000Z'),
      makeItem('static-bloom', 'item-1', 'Éclair', 'Björk', '2026-01-03T00:00:00.000Z'),
      makeItem('night-swimming', 'item-2', 'Apple', 'Mira Vale', '2026-01-02T00:00:00.000Z'),
    ]
    const playlist: PlaylistDetail = {
      id: '00000000-0000-7000-8900-000000000099',
      name: 'Test Playlist',
      description: null,
      ownerId: 'user-1',
      ownerName: 'Tester',
      isPublic: false,
      collaborative: false,
      collaboratorRole: null,
      folderId: null,
      trackCount: items.length,
      durationMs: items.reduce((sum, entry) => sum + entry.track.durationMs, 0),
      artworks: [],
      updatedAt: '2026-01-03T00:00:00.000Z',
      items,
    }
    const onMove = vi.fn()
    const onRemove = vi.fn()
    const onRemoveMany = vi.fn(async () => {})
    const noop = () => {}
    const noopAsync = async () => {}

    const { container } = renderWithApp(
      <PlaylistView
        playlist={playlist}
        owned
        onEdit={noop}
        onTogglePublic={noopAsync}
        onDelete={noop}
        onMove={onMove}
        onRemove={onRemove}
        onRemoveMany={onRemoveMany}
      />,
    )

    const rowNodes = () => [...container.querySelectorAll<HTMLElement>('[data-slot="track-row"]')]
    const rowTitles = () => rowNodes().map(row => (row.textContent?.includes('Zebra') ? 'Zebra' : row.textContent?.includes('Éclair') ? 'Éclair' : 'Apple'))
    const dragRow = (from: number, to: number) => {
      const nodes = rowNodes()
      const types: string[] = []
      const dataTransfer = {
        types,
        setData(type: string) { types.push(type) },
        getData: () => '',
        setDragImage() {},
        effectAllowed: '',
        dropEffect: '',
      }
      fireEvent.dragStart(nodes[from]!, { dataTransfer })
      fireEvent.dragOver(nodes[to]!, { dataTransfer, clientY: 100 })
      fireEvent.drop(nodes[to]!, { dataTransfer, clientY: 100 })
      fireEvent.dragEnd(nodes[from]!)
    }

    expect(rowTitles()).toEqual(['Zebra', 'Éclair', 'Apple'])
    // Drag reorder works in custom order with an empty query.
    dragRow(0, 2)
    expect(onMove).toHaveBeenCalledTimes(1)
    onMove.mockClear()

    // Repeated typing filters case/accent-insensitively and disables drag reorder.
    const input = screen.getByPlaceholderText('Find in playlist')
    fireEvent.change(input, { target: { value: 'a' } })
    expect(rowTitles()).toEqual(['Zebra', 'Éclair', 'Apple'])
    dragRow(0, 2)
    expect(onMove).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: 'e' } })
    fireEvent.change(input, { target: { value: 'ec' } })
    fireEvent.change(input, { target: { value: 'eclair' } })
    fireEvent.change(input, { target: { value: 'eclair ' } })
    expect(rowTitles()).toEqual(['Éclair'])
    // Play button on the filtered row targets the filtered song.
    const playButton = rowNodes()[0]!.querySelector<HTMLButtonElement>('[data-slot="row-play"]')!
    expect(playButton).toHaveAttribute('aria-label', 'Play Éclair')
    fireEvent.click(playButton)

    // Selecting the single filtered row (display index 0) and removing via the selection bar maps back to original playlist index 1.
    await userEvent.click(rowNodes()[0]!)
    await userEvent.click(screen.getByRole('button', { name: 'More options for the selected songs' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove from playlist' }))
    expect(onRemoveMany).toHaveBeenCalledWith([1])
    onRemoveMany.mockClear()

    // Non-matching query shows empty state with Show every song reset.
    fireEvent.change(input, { target: { value: 'no-such-song' } })
    expect(screen.getByText('No songs match')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show every song' }))
    expect(rowTitles()).toEqual(['Zebra', 'Éclair', 'Apple'])
    dragRow(0, 2)
    expect(onMove).toHaveBeenCalledTimes(1)
    onMove.mockClear()

    // Sorting by Recently added reorders newest-first and disables drag reorder, while removal still maps to original index.
    await userEvent.click(screen.getByRole('combobox', { name: 'Sort songs' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Recently added' }))
    expect(rowTitles()).toEqual(['Éclair', 'Apple', 'Zebra'])
    dragRow(0, 2)
    expect(onMove).not.toHaveBeenCalled()
    await userEvent.click(rowNodes()[1]!)
    await userEvent.click(screen.getByRole('button', { name: 'More options for the selected songs' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove from playlist' }))
    expect(onRemoveMany).toHaveBeenCalledWith([2])
  })
})
