import type { MixDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts'
import { usePlayerControls } from '@/player/player-context'
import { useTrackActions } from '@/player/use-track-actions'
import { Rail } from './Rail'
import { TrackList } from './TrackList'

/** Rows of a column, and columns shown before See all. */
const rows = 4
const columns = 4

/**
 * The end of an album page, as on iOS: the first songs of the album's Similar songs mix in columns
 * of four that page sideways (a rail), the next column showing at the edge. A song plays the
 * whole mix from there; See all opens the mix. The mix opens on the album's own best-known song,
 * which the page has just listed, so the columns start after it.
 */
export function SimilarSongs({ mix, albumId }: { mix: MixDetail; albumId: string }) {
  const shown = mix.tracks.filter(track => track.album?.id !== albumId).slice(0, rows * columns)
  if (!shown.length) return null
  const context: PlaybackContext = { type: 'mix', id: mix.id, title: mix.name }
  const groups = Array.from({ length: Math.ceil(shown.length / rows) }, (_, index) => shown.slice(index * rows, (index + 1) * rows))
  return (
    <Rail title="Similar songs" href={`/similar/album/${albumId}`}>
      {groups.map((group, index) => (
        // One column fills a phone but for a glimpse of the next; wider, two or three show.
        <div key={group[0]!.id} className="w-[min(82vw,24rem)] shrink-0 snap-start">
          <SimilarColumn mix={mix} tracks={group} context={context} label={`Similar songs, column ${index + 1}`} />
        </div>
      ))}
    </Rail>
  )
}

function SimilarColumn({ mix, tracks, context, label }: { mix: MixDetail; tracks: TrackSummary[]; context: PlaybackContext; label: string }) {
  const controls = usePlayerControls()
  const at = (index: number) => mix.tracks.indexOf(tracks[index]!)
  const actions = useTrackActions(tracks, context, {
    onPlay: index => controls.playTracks(mix.tracks, at(index), context),
    onContinue: index => controls.continueFrom(mix.tracks, at(index), context),
  })
  return <div className="-mx-2"><TrackList label={label} tracks={tracks} variant="compact" header={false} {...actions} /></div>
}
