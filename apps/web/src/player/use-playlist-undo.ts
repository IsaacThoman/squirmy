import { queryKeys } from '@squirmy/contracts/runtime'
import type { AddPlaylistItemsResult, PlaylistDetail, TrackSummary } from '@squirmy/contracts'
import { useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '@/api/errors'
import { useApi } from '@/api/services'
import { useExternalSession } from '@/auth/external'
import { useCurrentUser } from '@/auth/session'
import { plural } from '@/lib/format'
import { useEventCallback } from '@/lib/use-event-callback'
import { usePlayerControls } from './player-context'

/**
 * Says on the player's status line that songs went into or out of a playlist, with Undo. Undo
 * names the playlist's items, never the songs: it takes out only the items that were added and
 * puts back only the ones removed, so a copy added by hand meanwhile stays. Other music servers
 * give items new ids as a playlist changes, so there the line has no Undo.
 */
export function usePlaylistUndo() {
  const api = useApi()
  const external = useExternalSession() !== null
  const queryClient = useQueryClient()
  const user = useCurrentUser()
  const { tell } = usePlayerControls()

  const say = (message: string, playlist: PlaylistDetail, undo: (() => Promise<PlaylistDetail>) | undefined, announced?: boolean) => {
    const canUndo = !external && (playlist.ownerId === user.id || playlist.collaboratorRole === 'edit')
    const run = () => void undo?.().then(
      detail => queryClient.setQueryData(queryKeys.playlist(detail.id), detail),
      (error: unknown) => tell({ message: 'Couldn’t undo', detail: errorMessage(error), tone: 'error' }),
    )
    tell({ message, tone: 'info', announced, action: undo && canUndo ? { label: 'Undo', run } : undefined })
  }

  /** `announced`: the control that added them reads it out itself (a menu entry, a sidebar row). */
  const added = useEventCallback(({ addedItemIds, ...playlist }: AddPlaylistItemsResult, asked: number, announced?: boolean) => {
    const count = addedItemIds?.length ?? asked
    // Someone else had just added all of them.
    if (!count) return
    say(
      count === 1 ? `Added to ${playlist.name}` : `Added ${plural(count, 'song')} to ${playlist.name}`,
      playlist,
      addedItemIds && (() => api.userdata.removePlaylistItems(playlist.id, addedItemIds)),
      announced,
    )
  })
  const removed = useEventCallback((playlist: PlaylistDetail, items: { itemId: string; track: Pick<TrackSummary, 'title'> }[]) => say(
    items.length === 1 ? `Removed “${items[0].track.title}”` : `Removed ${plural(items.length, 'song')}`,
    playlist,
    () => api.userdata.restorePlaylistItems(playlist.id, items.map(item => item.itemId)),
  ))
  return { added, removed }
}
