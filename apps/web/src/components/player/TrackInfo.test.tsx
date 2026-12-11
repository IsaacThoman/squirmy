import { streamFormat } from '@squirmy/client-core'
import type { SignalPath } from '@squirmy/contracts'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { devices, thisDeviceId } from '@/fixtures/server'
import type { Player, PlayerControls, PlayerState } from '@/player/player-context'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { FormatPill } from '@/components/music/FormatPill'
import { TrackInfoDialog } from './TrackInfo'

const song = track('amber')

const hiRes: SignalPath = {
  entryId: 'e1',
  trackId: song.id,
  deviceId: 'living-room',
  source: { codec: 'flac', lossless: true, bitrate: 4_608_000, sampleRate: 96_000, bitDepth: 24, channels: 2, bytes: 52_428_800, versionId: null },
  delivery: { profile: 'original', transcoded: false, codec: 'flac', lossless: true, bitrate: 4_608_000, sampleRate: 96_000, bitDepth: 24, reason: null, local: false },
  normalization: { mode: 'auto', applied: 'album', gainDb: -2.5 },
}

const transcoded: SignalPath = {
  ...hiRes,
  deviceId: thisDeviceId,
  delivery: { profile: 'aac_256', transcoded: true, codec: 'aac', lossless: false, bitrate: 256_000, sampleRate: 48_000, bitDepth: null, reason: 'codec', local: false },
}

function player(state: Partial<PlayerState>): Player {
  const value: PlayerState = {
    current: { track: song, entry: { id: 'e1', trackId: song.id, albumId: null, durationMs: song.durationMs, state: 'ready' } },
    playing: true, waiting: false, loading: false, blocked: false, volume: 1, volumes: {}, shuffle: false, repeat: 'off', autoplay: false, context: null,
    manual: [], queue: [], history: [], previous: [], autoplayQueue: [], devices, thisDeviceId, activeDeviceId: thisDeviceId, away: null, lyrics: null,
    detached: false, canDetach: true,
    ...state,
  }
  return { state: value, controls: {} as PlayerControls }
}

function BadgeAndInfo({ value }: { value: Player }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <FormatPill format={streamFormat(value.state.signal)} onOpen={() => setOpen(true)} />
      <TrackInfoDialog player={value} open={open} onOpenChange={setOpen} />
    </>
  )
}

describe('format pill', () => {
  it('names what reaches the device: a lossless codec alone, a lossy one with its bitrate', () => {
    const { unmount } = renderWithApp(<FormatPill format={streamFormat(hiRes)} onOpen={() => {}} />)
    expect(screen.getByRole('button', { name: 'FLAC, lossless, track info' })).toHaveTextContent(/^FLAC$/)
    unmount()
    // A lossless file transcoded on its way plays as the transcode.
    const second = renderWithApp(<FormatPill format={streamFormat(transcoded)} onOpen={() => {}} />)
    expect(screen.getByRole('button', { name: 'AAC, 256 kilobits per second, track info' })).toHaveTextContent(/^AAC 256kbps$/)
    second.unmount()
    renderWithApp(<FormatPill format={streamFormat(null)} onOpen={() => {}} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('track info', () => {
  it('opens from the badge with what the device playing it says, named as the devices list names it', async () => {
    renderWithApp(<BadgeAndInfo value={player({ activeDeviceId: 'living-room', signal: hiRes })} />)
    await userEvent.click(screen.getByRole('button', { name: 'FLAC, lossless, track info' }))
    const dialog = screen.getByRole('dialog', { name: 'Track info' })
    expect(within(dialog).getByText(song.title)).toBeInTheDocument()
    expect(within(dialog).getByText('Living Room')).toBeInTheDocument()
    expect(within(dialog).getByText('FLAC · Hi-Res Lossless')).toBeInTheDocument()
    expect(within(dialog).getByText('24-bit')).toBeInTheDocument()
    expect(within(dialog).getByText('96 kHz')).toBeInTheDocument()
    expect(within(dialog).getByText('50 MB')).toBeInTheDocument()
    expect(within(dialog).getByText('Original file')).toBeInTheDocument()
    expect(within(dialog).getByText('Album level, −2.5 dB')).toBeInTheDocument()
  })

  it('says a stream is a transcode, and why', () => {
    renderWithApp(<TrackInfoDialog player={player({ signal: transcoded })} open onOpenChange={() => {}} />)
    const dialog = screen.getByRole('dialog', { name: 'Track info' })
    expect(within(dialog).getByText('This browser')).toBeInTheDocument()
    expect(within(dialog).getByText('Transcoded to AAC 256 kbps')).toBeInTheDocument()
    expect(within(dialog).getByText('The device can’t play the original format')).toBeInTheDocument()
  })

  it('lists the song’s versions, marks the one playing, and switches the song to another', async () => {
    const { services, api } = fakeServices()
    const base = { title: 'Low Tide', disambiguation: null, releaseDate: '2024-05-01', country: null, label: null, catalogNumber: null, format: 'CD', identified: true }
    const versions = [
      { ...base, id: `${song.id}:hi_res_lossless`, albumId: song.album!.id, albumTitle: song.album!.title, quality: { tier: 'hi_res_lossless' as const, codec: 'flac', sampleRate: 96_000, bitDepth: 24, bitrate: 3_000_000 } },
      { ...base, id: `${song.id}:lossy`, albumId: 'single', albumTitle: 'Amber (single)', format: 'Digital Media', quality: { tier: 'lossy' as const, codec: 'aac', sampleRate: 44_100, bitDepth: null, bitrate: 256_000 } },
    ]
    api.catalog.trackVersions.mockResolvedValue({ trackId: song.id, versions, versionId: null, albumVersionId: null })
    const forgetPlayback = vi.fn()
    const value = player({ signal: { ...hiRes, source: { ...hiRes.source!, versionId: versions[0]!.id } } })
    value.controls = { forgetPlayback } as unknown as PlayerControls
    renderWithApp(<TrackInfoDialog player={value} open onOpenChange={() => {}} />, '/', services)
    const group = await screen.findByRole('radiogroup', { name: 'Versions' })
    const [automatic, own, single] = within(group).getAllByRole('radio')
    expect(automatic).toHaveAttribute('aria-checked', 'true')
    expect(own).toHaveTextContent('2024 · CD')
    expect(own).toHaveTextContent('Hi-Res Lossless · FLAC 24-bit/96 kHz')
    expect(own).toHaveTextContent('Playing')
    expect(single).toHaveTextContent('AAC · 256 kbps · Amber (single)')
    expect(single).not.toHaveTextContent('Playing')

    api.catalog.trackVersions.mockResolvedValue({ trackId: song.id, versions, versionId: versions[1]!.id, albumVersionId: null })
    await userEvent.click(single!)
    expect(api.catalog.pickVersion).toHaveBeenCalledWith('track', song.id, versions[1]!.id)
    expect(forgetPlayback).toHaveBeenCalledWith(song.id)
    await waitFor(() => expect(within(group).getAllByRole('radio')[2]).toHaveAttribute('aria-checked', 'true'))
    await userEvent.click(within(group).getAllByRole('radio')[0]!)
    expect(api.catalog.clearVersion).toHaveBeenCalledWith('track', song.id)
  })

  it('shows no versions for a song the server holds once', async () => {
    renderWithApp(<TrackInfoDialog player={player({ signal: hiRes })} open onOpenChange={() => {}} />)
    await screen.findByRole('dialog', { name: 'Track info' })
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('says so when the device playing did not report', () => {
    renderWithApp(<TrackInfoDialog player={player({ activeDeviceId: 'phone', signal: null })} open onOpenChange={() => {}} />)
    expect(screen.getByRole('dialog')).toHaveTextContent('Alex’s iPhone hasn’t said how it plays this song. It may need an update.')
  })
})
