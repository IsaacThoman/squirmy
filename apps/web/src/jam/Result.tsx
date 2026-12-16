import type { SearchItem } from '@squirmy/client-core'
import type { TrackSummary } from '@squirmy/contracts'
import { ChevronRight, ListPlus } from 'lucide-react'
import { Equalizer } from '@/components/music/Equalizer'
import { searchItemText, searchRowClass } from '@/components/music/search-row'
import { SearchItemArt, SearchRowBody } from '@/components/music/SearchRow'
import { useTrackRowMenu } from '@/components/music/TrackRowMenu'
import { IconButton } from '@/components/ui/icon-button'
import { isPlayable, unavailableLabel } from '@/lib/catalog'
import { formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useTrackPlayback } from '@/player/player-context'
import { songMenu, type MusicActions } from './actions'
import { guestViewer, type GuestContext } from './remote'

type ResultProps = {
  item: SearchItem
  actions: MusicActions
  context: GuestContext
  list?: TrackSummary[]
}

const rowClass = cn(searchRowClass(false, false), 'min-h-14 py-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring')

function Song({ item, actions, context, list }: ResultProps & { item: Extract<SearchItem, { type: 'track' }> }) {
  const { track } = item
  const { rowProps, trigger, renderMenu } = useTrackRowMenu()
  const playback = useTrackPlayback(track.id)
  const available = isPlayable(track, guestViewer)
  const play = () => actions.controls.play(list ?? [track], context, track)
  const add = () => actions.controls.enqueue([track], 'last')
  const detail = available ? (list ? track.artistCredit : searchItemText(item).detail) : unavailableLabel(track, guestViewer)
  return (
    <div {...rowProps} className="flex items-center gap-0.5 rounded-md data-[state=open]:bg-accent">
      <button type="button" aria-label={available ? 'Play ' + track.title : track.title + ', ' + detail} disabled={!available} onClick={play} className={cn(rowClass, 'min-w-0 flex-1')}>
        <SearchRowBody
          art={(
            <span className="relative size-10 shrink-0">
              <SearchItemArt item={item} dimmed={!available} className="size-full" />
              {playback && <span className="absolute inset-0 grid place-items-center rounded-cover-sm bg-black/50"><Equalizer playing={playback === 'playing'} className="h-3 text-white" /></span>}
            </span>
          )}
          title={track.title} detail={detail} snippet={item.matchDetail} explicit={track.explicit ?? false}
          dimmed={!available} current={Boolean(playback)}
        />
        {track.durationMs > 0 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground max-[359px]:hidden">{formatDuration(track.durationMs)}</span>}
      </button>
      {available && <IconButton label={'Add ' + track.title + ' to queue'} onClick={add} className="pointer-coarse:size-11"><ListPlus /></IconButton>}
      {trigger(track.title, 'pointer-coarse:size-11')}
      {renderMenu(() => songMenu(actions, track, play))}
    </div>
  )
}

export function Result(props: ResultProps) {
  const { item, actions } = props
  if (item.type === 'track') return <Song {...props} item={item} />
  if (item.type === 'playlist') return null
  const open = () => actions.open({ kind: item.type, id: item.type === 'artist' ? item.artist.id : item.album.id })
  return (
    <button type="button" onClick={open} className={rowClass}>
      <SearchRowBody art={<SearchItemArt item={item} className="size-10" />} {...searchItemText(item)} />
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
