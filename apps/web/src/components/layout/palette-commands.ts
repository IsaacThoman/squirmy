import { listedDevices, sleepTimerChoices } from '@squirmy/client-core'
import { nextVisualizerMode, VISUALIZER_MODES } from '@squirmy/visualizers'
import {
  AudioLines, AudioWaveform, Disc3, Heart, Infinity as InfinityIcon, Keyboard, ListMusic, ListPlus, ListX, MessageSquareQuote, MicVocal, MonitorSpeaker, PanelLeft, Pause, PictureInPicture2, Play, Repeat,
  Moon, Repeat1, Settings, Share2, Shuffle, SkipBack, SkipForward, TimerOff, Users, Volume2, VolumeX, Maximize2,
} from 'lucide-react'
import { useNavigate } from 'react-router'
import { useIsExternal } from '@/auth/external'
import { isPlayable } from '@/lib/catalog'
import { isApple } from '@/lib/platform'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { labelDevice, usePlayer } from '@/player/player-context'
import { getVisualizerSettings, setVisualizerSettings } from '@/player/visualizer-settings'
import { useOpenJam } from '@/components/player/listen-together'
import { toggleMute } from '@/components/player/mute'
import type { SettingsSection } from '@/components/settings/settings-dialog'
import type { ShellCommands } from './AppShell'
import type { PaletteCommand } from './SearchDialog'

const mod = isApple ? '⌘' : 'Ctrl+'
const shift = isApple ? '⇧' : 'Shift+'
const similarKeywords = ['similar', 'sonic', 'sound', 'mix']

const settingsSections: { section: SettingsSection; label: string; keywords?: string[] }[] = [
  { section: 'playback', label: 'Playback' },
  { section: 'appearance', label: 'Appearance' },
  { section: 'account', label: 'Account' },
  { section: 'scrobbling', label: 'Scrobbling' },
  { section: 'history', label: 'Listening history', keywords: ['import', 'export', 'listenbrainz', 'last.fm', 'spotify'] },
]

/**
 * What the command palette (⌘K) can do, worded by what each would do now ("Pause" while it
 * plays). The list is built when the dialog renders, which it does only while open.
 */
export function usePaletteCommands(shell: ShellCommands): PaletteCommand[] {
  const { state, controls } = usePlayer()
  const isExternal = useIsExternal()
  const openJam = useOpenJam()
  const library = useLibrary()
  const navigate = useNavigate()
  const viewer = useViewer()
  const track = state.current?.track
  const album = track?.album
  const none = !track
  const deviceId = state.activeDeviceId ?? state.thisDeviceId
  const nextRepeat = state.repeat === 'off' ? 'Repeat all' : state.repeat === 'all' ? 'Repeat one' : 'Turn off repeat'
  // Devices that playback can move to: the shared session's, other than the one playing.
  const targets = state.singleDevice || state.detached ? [] : listedDevices(state.devices, state.thisDeviceId).filter(device => !device.detached && device.id !== deviceId)
  const visibleSettings = isExternal ? settingsSections.filter(({ section }) => section === 'playback' || section === 'appearance' || section === 'account') : settingsSections

  return [
    { id: 'play-pause', label: state.playing ? 'Pause' : 'Play', icon: state.playing ? Pause : Play, keywords: ['resume', 'stop', 'toggle playback'], shortcut: 'Space', disabled: none, run: controls.togglePlay },
    { id: 'next', label: 'Next song', icon: SkipForward, keywords: ['skip', 'forward'], shortcut: `${shift}→`, disabled: none, run: controls.next },
    { id: 'previous', label: 'Previous song', icon: SkipBack, keywords: ['back', 'restart'], shortcut: `${shift}←`, disabled: none, run: controls.previous },
    { id: 'shuffle', label: state.shuffle ? 'Turn off shuffle' : 'Turn on shuffle', icon: Shuffle, keywords: ['random'], shortcut: 'S', run: () => controls.setShuffle(!state.shuffle) },
    { id: 'repeat', label: nextRepeat, icon: state.repeat === 'all' ? Repeat1 : Repeat, keywords: ['loop', 'repeat'], shortcut: 'R', run: controls.cycleRepeat },
    { id: 'autoplay', label: state.autoplay ? 'Turn off Autoplay' : 'Turn on Autoplay', icon: InfinityIcon, keywords: ['similar', 'keep playing'], run: () => controls.setAutoplay(!state.autoplay) },
    { id: 'mute', label: state.volume === 0 ? 'Unmute' : 'Mute', icon: state.volume === 0 ? Volume2 : VolumeX, keywords: ['volume', 'sound'], shortcut: 'M', run: () => toggleMute(state.volume, deviceId, volume => controls.setVolume(volume)) },
    ...(track ? [
      {
        id: 'like',
        label: track.liked ? `Remove “${track.title}” from your library` : `Save “${track.title}” to your library`,
        icon: Heart,
        keywords: ['like', 'heart', 'favorite', 'unlike'],
        shortcut: 'L',
        run: () => void library.setSaved({ type: 'track', id: track.id, title: track.title }, !track.liked),
      },
      { id: 'similar-track', label: `Similar to “${track.title}”`, icon: AudioWaveform, keywords: similarKeywords, disabled: !isPlayable(track, viewer), run: () => void navigate(`/similar/track/${track.id}`) },
      ...(library.sharingEnabled ? [{ id: 'share', label: `Share “${track.title}”…`, icon: Share2, keywords: ['public link', 'send'], run: () => library.share({ kind: 'track', id: track.id, albumId: track.album?.id ?? null, title: track.title }) }] : []),
      ...(album ? [
        { id: 'go-album', label: `Go to “${album.title}”`, icon: Disc3, keywords: ['album of the song playing'], run: () => void navigate(`/album/${album.id}`) },
        { id: 'similar-album', label: `Similar to “${album.title}”`, icon: AudioWaveform, keywords: [...similarKeywords, 'album'], run: () => void navigate(`/similar/album/${album.id}`) },
      ] : []),
      ...track.artists.map(artist => ({ id: `go-artist:${artist.id}`, label: `Go to ${artist.name}`, icon: MicVocal, keywords: ['artist of the song playing'], run: () => void navigate(`/artist/${artist.id}`) })),
    ] : []),
    // The session's sleep timer, where the server takes one: each length and end, and off.
    ...(state.canSetSleepTimer ? [
      ...sleepTimerChoices(state.context).map(choice => ({
        id: `sleep:${choice.id}`,
        label: `Sleep timer: ${choice.label}`,
        icon: Moon,
        keywords: ['sleep', 'stop playing', 'timer'],
        run: () => controls.setSleepTimer(choice.request),
      })),
      ...(state.sleepTimer ? [{ id: 'sleep:off', label: 'Turn off the sleep timer', icon: TimerOff, keywords: ['sleep', 'timer'], run: () => controls.setSleepTimer(null) }] : []),
    ] : []),
    { id: 'queue', label: shell.queueOpen ? 'Hide queue' : 'Show queue', icon: ListMusic, keywords: ['up next'], shortcut: 'Q', run: shell.toggleQueue },
    { id: 'lyrics', label: shell.lyricsOpen ? 'Hide lyrics' : 'Show lyrics', icon: MessageSquareQuote, keywords: ['words', 'karaoke'], shortcut: 'Y', disabled: none, run: shell.toggleLyrics },
    { id: 'now-playing', label: 'Open Now Playing', icon: Maximize2, keywords: ['full screen', 'player'], disabled: none, run: shell.openNowPlaying },
    { id: 'visualizer-toggle', label: shell.visualizerOpen ? 'Exit visualizer' : 'Toggle visualizer', icon: AudioWaveform, keywords: ['visualizer', 'visuals', 'shader', 'gpu', 'spectrum', 'scope'], shortcut: 'V', run: shell.toggleVisualizer },
    {
      id: 'visualizer-next',
      label: 'Next visualizer mode',
      icon: AudioWaveform,
      keywords: ['visualizer', 'visuals', 'cycle', 'mode', 'shader'],
      shortcut: ']',
      run: () => {
        setVisualizerSettings({ mode: nextVisualizerMode(getVisualizerSettings().mode) })
        shell.openVisualizer()
      },
    },
    ...VISUALIZER_MODES.map(mode => ({
      id: `visualizer-mode:${mode.id}`,
      label: `Visualizer: ${mode.name}`,
      icon: AudioWaveform,
      keywords: ['visualizer', 'visuals', 'shader', mode.shortName.toLowerCase(), ...mode.name.toLowerCase().split(' ')],
      run: () => {
        setVisualizerSettings({ mode: mode.id })
        shell.openVisualizer()
      },
    })),
    ...(shell.togglePopOut ? [{ id: 'pop-out', label: shell.poppedOut ? 'Close pop-out player' : 'Pop out player', icon: PictureInPicture2, keywords: ['picture in picture', 'mini player', 'window'], run: shell.togglePopOut }] : []),
    ...(!isExternal && state.canJam && !state.detached && openJam ? [{
      id: 'listen-together', label: state.jam ? 'Listening together' : 'Listen together', icon: Users,
      keywords: ['guests', 'remote', 'QR code', 'invite link', 'jam'], run: openJam,
    }] : []),
    ...targets.map(device => ({ id: `device:${device.id}`, label: `Play on ${labelDevice(state, device).name}`, icon: MonitorSpeaker, keywords: ['switch device', 'transfer', 'speaker'], run: () => controls.transfer(device.id) })),
    { id: 'clear-queue', label: 'Clear queue', icon: ListX, keywords: ['empty up next'], disabled: !state.manual.length, run: controls.clearQueue },
    { id: 'new-playlist', label: 'New playlist', icon: ListPlus, keywords: ['create playlist'], run: () => library.newPlaylist() },
    ...(!isExternal ? [{ id: 'new-mix', label: 'New mix', icon: AudioLines, keywords: ['create mix', 'custom mix'], run: () => library.newMix() }] : []),
    { id: 'sidebar', label: 'Fold or unfold the sidebar', icon: PanelLeft, keywords: ['collapse', 'expand', 'toggle sidebar'], shortcut: `${mod}B`, run: shell.toggleSidebar },
    { id: 'settings', label: 'Open settings', icon: Settings, keywords: ['preferences', 'options'], shortcut: `${mod},`, run: () => shell.openSettings() },
    ...visibleSettings.map(({ section, label, keywords = [] }) => ({ id: `settings:${section}`, label: `${label} settings`, icon: Settings, keywords: ['preferences', ...keywords], run: () => shell.openSettings(section) })),
    { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard, keywords: ['keys', 'help', 'hotkeys'], shortcut: '?', run: shell.showShortcuts },
  ]
}
