import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { albumDetail, summary, track } from '@/fixtures/catalog'
import { downloadKey, emptyDownloads, offlineTrackKey, type DownloadIndex, type OfflineDownloadStore } from '@/lib/offline-downloads'
import { OnDemandContext } from '@/player/on-demand-context'
import { renderWithApp } from '@/test/render'
import { OfflineDownloadsContext } from './context'
import { DownloadsPanel } from './DownloadsPanel'

describe('DownloadsPanel', () => {
  it('disables Play for track-blocked and artist-blocked downloaded songs and collections', () => {
    const blockedSong = { ...track('night-swimming'), blocked: true }
    const artistBlockedSong = track('amber')
    const album = summary(albumDetail(blockedSong.album!.id)!)
    const blockedKey = offlineTrackKey(blockedSong.id, blockedSong.album?.id)
    const artistKey = offlineTrackKey(artistBlockedSong.id, artistBlockedSong.album?.id)
    const descriptor = {
      trackId: blockedSong.id, albumId: blockedSong.album?.id ?? null, fileId: blockedSong.id, url: '/stream',
      expiresAt: '2026-11-29T00:00:00Z', profile: 'original' as const, transcoded: false, mime: 'audio/flac',
      codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16,
      durationMs: blockedSong.durationMs, bytes: 100, normalization: null,
      source: { codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 100, versionId: null },
      transcodeReason: null, timing: null,
    }
    const index: DownloadIndex = {
      ...emptyDownloads,
      tracks: {
        [blockedKey]: { cacheKey: 'c1', track: blockedSong, descriptor, lyrics: null, bytes: 100 },
        [artistKey]: { cacheKey: 'c2', track: artistBlockedSong, descriptor: { ...descriptor, trackId: artistBlockedSong.id }, lyrics: null, bytes: 100 },
      },
      groups: {
        [downloadKey({ kind: 'album', summary: album })]: { target: { kind: 'album', summary: album }, keys: [blockedKey] },
      },
    }
    const store = {
      getIndex: () => index,
      getProgress: () => null,
      subscribe: () => () => {},
      remove: vi.fn(async () => {}),
      removeTrack: vi.fn(async () => {}),
    } as unknown as OfflineDownloadStore

    renderWithApp(
      <OnDemandContext value={{ viewer: { role: 'member', canAcquire: false, blockedArtistIds: [artistBlockedSong.artists[0]!.id] } }}>
        <OfflineDownloadsContext value={{ store, canDownload: true, error: null, download: vi.fn(async () => {}) }}>
          <DownloadsPanel />
        </OfflineDownloadsContext>
      </OnDemandContext>,
    )

    expect(screen.getByRole('button', { name: `Play ${album.title}` })).toBeDisabled()
    expect(screen.getByRole('button', { name: `Play ${blockedSong.title}` })).toBeDisabled()
    expect(screen.getByRole('button', { name: `Play ${artistBlockedSong.title}` })).toBeDisabled()
  })
})
