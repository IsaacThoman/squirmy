import type { MixSummary, PlaylistSummary } from '@squirmy/contracts'
import { History, ListEnd, ListMusic, ListPlus, ListStart, Pencil, Play, Plus, RefreshCw, Save, Shuffle, SlidersHorizontal, Trash2 } from 'lucide-react'
import type { MenuEntry } from '@/components/ui/menu'
import { librarySaveEntry } from './library-save-entry'

/**
 * Daily mix covers show their slot ("Mix 1"); seeded mixes say "Mix". A custom mix's cover says
 * nothing: its name is beside it wherever the cover shows, and it is not one of a numbered set.
 */
export const mixSlot = (mix: Pick<MixSummary, 'name' | 'seed'> & { custom?: boolean }) => mix.custom ? undefined : mix.seed ? 'Mix' : mix.name.split(' · ')[0] ?? mix.name

/** What only a custom mix's menu offers: it is the user's own, changed and removed rather than saved. */
export type CustomMixMenu = {
  onRefresh: () => void | Promise<unknown>
  onEdit: () => void | Promise<unknown>
  onSnapshot: () => void | Promise<unknown>
  /** Opens its past refreshes, where there is room to list them (its page). */
  onRuns?: () => void
  onDelete: () => void
}

/**
 * What a mix's menu offers, on its page and its card: play it in order or shuffled (on a card;
 * its page has its own Play and Shuffle), queue it, save it to the library, or keep it as a
 * playlist (a mix changes every day; a playlist made of it does not). A mix made for the user
 * can be made into a custom mix (`onCustomize`); a custom mix (`custom`) is refreshed, edited,
 * saved as a playlist or deleted instead of saved to the library.
 */
export function mixMenuEntries({ onPlay, onShuffle, onEnqueue, playlists, onAddToPlaylist, liked, onToggleSaved, onCustomize, custom }: {
  onPlay?: () => void
  onShuffle?: () => void
  onEnqueue: (placement: 'next' | 'last') => void | Promise<unknown>
  playlists: PlaylistSummary[]
  onAddToPlaylist: (playlist: PlaylistSummary | null) => void | Promise<unknown>
  liked?: boolean
  onToggleSaved?: () => void | Promise<unknown>
  onCustomize?: () => void | Promise<unknown>
  custom?: CustomMixMenu
}): MenuEntry[] {
  return [
    ...(onPlay ? [{ label: 'Play', icon: <Play />, onSelect: onPlay }] : []),
    ...(onShuffle ? [{ label: 'Shuffle', icon: <Shuffle />, onSelect: onShuffle }] : []),
    { label: 'Play next', icon: <ListStart />, onSelect: () => onEnqueue('next'), done: 'Playing next' },
    { label: 'Add to queue', icon: <ListEnd />, onSelect: () => onEnqueue('last'), done: 'Added to queue' },
    {
      kind: 'submenu',
      label: 'Add to playlist',
      icon: <ListPlus />,
      items: [
        { label: 'New playlist…', icon: <Plus />, onSelect: () => onAddToPlaylist(null) },
        ...(playlists.length ? [{ kind: 'separator' as const }] : []),
        ...playlists.map(playlist => ({ label: playlist.name, icon: <ListMusic />, onSelect: () => onAddToPlaylist(playlist), done: `Added to ${playlist.name}` })),
      ],
    },
    ...(custom
      ? [
          { kind: 'separator' as const },
          { label: 'Refresh now', icon: <RefreshCw />, onSelect: custom.onRefresh, done: 'Refreshed' },
          { label: 'Edit mix…', icon: <Pencil />, onSelect: custom.onEdit },
          { label: 'Save as playlist', icon: <Save />, onSelect: custom.onSnapshot, done: 'Saved to your playlists' },
          ...(custom.onRuns ? [{ label: 'Past refreshes…', icon: <History />, onSelect: custom.onRuns }] : []),
          { kind: 'separator' as const },
          { label: 'Delete mix…', icon: <Trash2 />, danger: true, onSelect: custom.onDelete },
        ]
      : [
          ...(onToggleSaved ? [librarySaveEntry({ liked: liked ?? false }, onToggleSaved)] : []),
          ...(onCustomize ? [{ label: 'Customize as mix…', icon: <SlidersHorizontal />, onSelect: onCustomize }] : []),
        ]),
  ]
}
