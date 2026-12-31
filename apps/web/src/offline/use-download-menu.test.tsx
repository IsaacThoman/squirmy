import type { TrackSummary } from '@squirmy/contracts'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DropdownMenu } from '@/components/ui/menu'
import { playlistSummaries, track } from '@/fixtures/catalog'
import { downloadKey, offlineTrackKey, type DownloadIndex, type OfflineDownloadStore, type OfflineTrack } from '@/lib/offline-downloads'
import { OnDemandContext } from '@/player/on-demand-context'
import { renderWithApp } from '@/test/render'
import { OfflineDownloadsContext, type OfflineDownloads } from './context'
import { DownloadedBadge } from './DownloadedBadge'
import { useDownloadMenu } from './use-download-menu'

const owned = [track('night-swimming'), track('amber')]
const elsewhere = Array.from({ length: 4 }, (_, i): TrackSummary => ({ ...track('soft-signal'), id: `elsewhere-${i}`, availability: 'on_demand' }))

function setup(songs: TrackSummary[]) {
  const target = { kind: 'playlist' as const, summary: { ...playlistSummaries[0]!, trackCount: songs.length } }
  let index: DownloadIndex = { tracks: {}, groups: {} }
  const listeners = new Set<() => void>()
  const store = {
    getIndex: () => index, getProgress: () => null, remove: vi.fn(async () => {}),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  } as unknown as OfflineDownloadStore
  // As the real store does: it saves what the server has a file for, and remembers only that.
  const download: OfflineDownloads['download'] = async (given, load) => {
    const saved = (await load()).filter(song => song.availability === 'server')
    const keys = saved.map(song => offlineTrackKey(song.id, song.album?.id))
    act(() => {
      index = { groups: { [downloadKey(given)]: { target, keys } }, tracks: Object.fromEntries(keys.map((key, i) => [key, { track: saved[i]! } as OfflineTrack])) }
      for (const listener of listeners) listener()
    })
    return true
  }
  function Subject() {
    const entries = useDownloadMenu(target, () => songs, true)
    return <><DropdownMenu trigger={<button>More</button>} entries={entries} /><DownloadedBadge target={target} /></>
  }
  renderWithApp(
    <OnDemandContext value={{ viewer: { role: 'admin', canAcquire: true } }}>
      <OfflineDownloadsContext value={{ store, download, canDownload: true, error: null, resumeError: null }}><Subject /></OfflineDownloadsContext>
    </OnDemandContext>,
  )
}
const choose = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'More' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Download for offline' }))
}

describe('useDownloadMenu', () => {
  it('says Downloaded, with the badge, when every song was saved', async () => {
    setup(owned)
    await choose()
    expect(await screen.findByRole('menuitem', { name: 'Downloaded' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Downloaded', hidden: true })).toBeInTheDocument()
  })

  it('says how many were saved when songs are not on the server, then and afterwards', async () => {
    setup([...owned, ...elsewhere])
    await choose()
    expect((await screen.findAllByText('2 of 6 songs saved')).length).toBeGreaterThan(0)
    expect(screen.queryByText('Downloaded')).toBeNull()
    expect(screen.queryByRole('img', { name: 'Downloaded', hidden: true })).toBeNull()
    await vi.waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), { timeout: 3000 })
    await userEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(await screen.findByRole('menuitem', { name: /Download for offline.*2 of 6 songs saved/ })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Remove download' })).toBeInTheDocument()
  })

  it('says so when none could be saved', async () => {
    setup(elsewhere)
    await choose()
    expect((await screen.findAllByText('0 of 4 songs saved. None are on the server.')).length).toBeGreaterThan(0)
    expect(screen.queryByText('Downloaded')).toBeNull()
  })
})
