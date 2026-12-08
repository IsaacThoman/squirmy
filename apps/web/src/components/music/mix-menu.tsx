import type { MixSummary, PlaylistSummary } from '@squirmy/contracts'
import { ListEnd, ListMusic, ListPlus, ListStart, Play, Plus, Shuffle } from 'lucide-react'
import type { MenuEntry } from '@/components/ui/menu'
import { librarySaveEntry } from './library-save-entry'

/** Daily mix covers show their slot ("Mix 1"); seeded mixes have no slot. */
export const mixSlot = (mix: Pick<MixSummary, 'name' | 'seed'>) => mix.seed ? 'Mix' : mix.name.split(' · ')[0] ?? mix.name

/**
 * What a mix's menu offers, on its page and its card: play it in order or shuffled (on a card;
 * its page has its own Play and Shuffle), queue it, save it to the library, or keep it as a
 * playlist (a mix changes every day; a playlist made of it does not).
 */
export function mixMenuEntries({ onPlay, onShuffle, onEnqueue, playlists, onAddToPlaylist, liked, onToggleSaved }: {
  onPlay?: () => void
  onShuffle?: () => void
  onEnqueue: (placement: 'next' | 'last') => void | Promise<unknown>
  playlists: PlaylistSummary[]
  onAddToPlaylist: (playlist: PlaylistSummary | null) => void | Promise<unknown>
  liked?: boolean
  onToggleSaved?: () => void | Promise<unknown>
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
    ...(onToggleSaved ? [librarySaveEntry({ liked: liked ?? false }, onToggleSaved)] : []),
  ]
}
