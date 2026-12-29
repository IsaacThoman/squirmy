import { useEffect, useRef } from 'react'
import { toggleMute } from '@/components/player/mute'
import { serverArtUrl } from '@/lib/artwork'
import { desktopBridge, type DesktopCommand, type DesktopPlaybackSnapshot } from '@/lib/desktop'
import { useEventCallback } from '@/lib/use-event-callback'
import { useLibraryCommands } from '@/player/library-context'
import { nowPlayingOutput, usePlayer, usePosition, type PositionClock } from '@/player/player-context'
import { useLoadingSpinner } from '@/player/use-still-loading'
import { useDesktop } from './context'
import { useShareNoticeAction } from './notice-action'

const idlePlayback: DesktopPlaybackSnapshot = {
  signedIn: false, hasTrack: false, playing: false, loading: false, waiting: false, title: null, artist: null, album: null,
  artworkUrl: null, liked: false, canLike: false, shuffle: false, repeat: 'off', muted: false, volume: 1, positionMs: 0,
  positionAt: 0, durationMs: 0, playbackRate: 1, statusMessage: null, statusDetail: null, statusTone: null,
  remoteDeviceName: null, playingLocally: false, sidebarOpen: false, nowPlayingOpen: false, queueOpen: false, lyricsOpen: false,
}

export function DesktopPlayback({ clock, repeat }: { clock: PositionClock; repeat: (mode: 'off' | 'all' | 'one') => void }) {
  const { state, controls } = usePlayer()
  const chrome = useDesktop()?.chrome
  const { current, volume, shuffle, status } = state
  useShareNoticeAction(status)
  const track = current?.track
  const duration = current?.entry.durationMs ?? 0
  const loading = useLoadingSpinner(current?.entry, state.waiting)
  const second = usePosition(position => Math.floor(position / 1000))
  const previous = useRef('')
  const command = useEventCallback((action: DesktopCommand) => {
    switch (action) {
      case 'volume-up': return controls.setVolume(volume + 0.05)
      case 'volume-down': return controls.setVolume(volume - 0.05)
      case 'toggle-mute': return toggleMute(volume, state.activeDeviceId ?? state.thisDeviceId, controls.setVolume)
      case 'toggle-shuffle': return controls.setShuffle(!shuffle)
      case 'repeat-all': return repeat('all')
      case 'repeat-one': return repeat('one')
      case 'repeat-off': return repeat('off')
    }
    if (!track) return
    switch (action) {
      case 'play-pause': return controls.togglePlay()
      case 'previous': return controls.previous()
      case 'next': return controls.next()
      case 'seek-back': return controls.seek(Math.max(0, clock.get() - 5000))
      case 'seek-forward': return controls.seek(Math.min(duration || Infinity, clock.get() + 5000))
    }
  })
  useEffect(() => {
    const bridge = desktopBridge()!
    const off = bridge.onCommand(command)
    return () => {
      off()
      previous.current = ''
      bridge.playback.publishState(idlePlayback)
    }
  }, [command])
  useEffect(() => {
    const output = nowPlayingOutput(state)
    const art = track?.album?.artwork
    const snapshot: DesktopPlaybackSnapshot = {
      signedIn: true, hasTrack: !!track, playing: state.playing, waiting: state.waiting, loading,
      title: track?.title ?? null, artist: track?.artistCredit ?? null, album: track?.album?.title ?? null,
      artworkUrl: art ? serverArtUrl(art, 600) || null : null, liked: !!track?.liked, canLike: !!track,
      shuffle, repeat: state.repeat, muted: volume === 0, volume, durationMs: duration, playbackRate: state.rate ?? 1,
      positionMs: clock.get(), positionAt: Date.now(),
      statusMessage: status?.message ?? null, statusDetail: status?.detail ?? null, statusTone: !status ? null : status.tone === 'error' ? 'error' : 'info',
      remoteDeviceName: output.remote ? output.device?.name ?? 'another device' : null,
      playingLocally: state.playing && !output.remote, sidebarOpen: !!chrome && (chrome.mobile ? chrome.drawerOpen : !chrome.collapsed),
      nowPlayingOpen: !!chrome?.nowPlayingOpen, lyricsOpen: !!chrome?.lyricsOpen, queueOpen: !!chrome?.queueOpen,
    }
    // Position is interpolated by the mini renderer. Send one anchor per second,
    // plus an immediate update for a changed song, transport, notice or view.
    const key = JSON.stringify({ ...snapshot, positionAt: 0, positionMs: second, entry: current?.entry.id })
    if (previous.current === key) return
    previous.current = key
    desktopBridge()?.playback.publishState(snapshot)
  }, [chrome, clock, current, duration, loading, second, shuffle, state, status, track, volume])
  return null
}

/** The Mini Player can still save the current song during full-screen pairing. */
export function DesktopLibraryCommands() {
  const { state } = usePlayer()
  const library = useLibraryCommands()
  const like = useEventCallback((command: DesktopCommand) => {
    const track = state.current?.track
    if (command === 'toggle-like' && track) void library.setSaved({ type: 'track', id: track.id, title: track.title }, !track.liked)
  })
  useEffect(() => desktopBridge()?.onCommand(like), [like])
  return null
}
