import type { PlaybackContext, QueueEntry, SessionState } from '@squirmy/contracts'

/**
 * What a player shows of the session's context, the same on every app: a short heading
 * ("Playing from album") over the context's name. Null when there is nothing worth saying,
 * as for a context without a name.
 */
export type ContextLabel = { heading: string; title: string }

export function contextLabel(context: PlaybackContext | null | undefined): ContextLabel | null {
  const title = context?.title?.trim()
  switch (context?.type) {
    case 'album':
    case 'playlist':
    case 'artist':
    case 'mix':
      return title ? { heading: `Playing from ${context.type}`, title } : null
    case 'search':
      return title ? { heading: 'Playing from search', title: `“${title}”` } : null
    case 'liked':
      return { heading: 'Playing from', title: title || 'Liked Songs' }
    case 'history':
      return { heading: 'Playing from', title: title || 'Recently played' }
    case 'other':
      return title ? { heading: 'Playing from', title } : null
    default:
      return null
  }
}

/**
 * What a player says it plays from: the context, or Autoplay once the song playing is one of
 * its suggestions, or the queue (`MANUAL_QUEUE_TITLE`) while it plays a song queued by hand
 * (`SessionState.fromManual`). The context stays the session's either way, for what comes
 * round again. A player that does not pass `fromManual` keeps naming the context then.
 */
export function playingFromLabel(
  context: PlaybackContext | null | undefined,
  current: Pick<QueueEntry, 'autoplay'> | null | undefined,
  { fromManual = false }: { fromManual?: boolean } = {},
): ContextLabel | null {
  if (current?.autoplay) return { heading: 'Playing from', title: 'Autoplay' }
  if (fromManual) return { heading: 'Playing from', title: MANUAL_QUEUE_TITLE }
  return contextLabel(context)
}

/** The context of tracks played from the results of `query`, which names it. */
export function searchContext(query: string): PlaybackContext {
  return { type: 'search', id: null, title: query.trim() || null }
}

/** The heading of the queue's songs added by hand (`SessionQueue.manual`), on every app. */
export const MANUAL_QUEUE_TITLE = 'Next in queue'

/**
 * The heading of the rest of what is playing (`SessionQueue.queue`), as streaming apps put it:
 * "Next from: <the context's name>", or "Next up" for a context without one.
 */
export function nextFromTitle(context: PlaybackContext | null | undefined): string {
  const label = contextLabel(context)
  return label ? `Next from: ${label.title}` : 'Next up'
}

/**
 * The heading of what lies behind the song playing in the current cycle
 * (`SessionQueue.playedInCycle`): "Previous from: <the context's name>", or "Previous"
 * for a context without one.
 */
export function previousFromTitle(context: PlaybackContext | null | undefined): string {
  const label = contextLabel(context)
  return label ? `Previous from: ${label.title}` : 'Previous'
}

/**
 * Whether a list a song row is in is another context than the session's, compared by type and
 * id: clicking the song playing there starts that list, and "Continue from here" moves the
 * session onto it, rather than the row pausing what plays. A list without a context (`null`) is
 * never another one.
 */
export function isOtherContext(list: Pick<PlaybackContext, 'type' | 'id'> | null | undefined, session: Pick<PlaybackContext, 'type' | 'id'> | null | undefined): boolean {
  if (!list) return false
  return !session || list.type !== session.type || (list.id ?? null) !== (session.id ?? null)
}

/**
 * How a collection's page (an album, a playlist, a mix, an artist…) stands in the session, for its
 * Play button: `playing` shows Pause, `paused` resumes where it was, and `null` starts the
 * collection. Autoplay's suggestions and a current entry whose music failed are not the
 * collection playing, though the session keeps its context; a song queued by hand is on the way
 * back to it, so it still counts.
 *
 * `within`: the songs shown, for a page that shows only some of its collection (a playlist being
 * searched, another list of an artist's songs). Paused on a song that is not among them, Play
 * starts what is shown rather than resume something else.
 */
export function collectionPlayback(
  list: Pick<PlaybackContext, 'type' | 'id'> | null | undefined,
  session: { context: Pick<PlaybackContext, 'type' | 'id'> | null | undefined; current: Pick<QueueEntry, 'trackId' | 'autoplay' | 'state'> | null } & Pick<SessionState, 'playing'>,
  within?: readonly { id: string }[],
): 'playing' | 'paused' | null {
  const { current, context, playing } = session
  if (!list || !current || current.autoplay || current.state === 'failed' || isOtherContext(list, context)) return null
  if (playing) return 'playing'
  return within && !within.some(track => track.id === current.trackId) ? null : 'paused'
}
