import type { PlaylistItem } from '@squirmy/contracts'
import type { SelectOption } from '@/components/ui/select'
import { searchText } from './library-state'

/** How a playlist's songs are listed. `custom` is the playlist's own order, the only one songs are dragged in. */
export type PlaylistSort = 'custom' | 'title' | 'artist' | 'album' | 'added' | 'duration'

export const playlistSortOptions: SelectOption<PlaylistSort>[] = [
  { value: 'custom', label: 'Custom order' },
  { value: 'title', label: 'Title' },
  { value: 'artist', label: 'Artist' },
  { value: 'album', label: 'Album' },
  { value: 'added', label: 'Recently added' },
  { value: 'duration', label: 'Length' },
]

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
/** Titles and names sort without a leading article, as the library's lists do. */
const sortable = (value: string) => value.replace(/^(the|a|an)\s+/i, '')

/** Equivalent queries can keep the rendered rows and their selection in place. */
export function playlistQueryKey(query: string): string {
  return searchText(query).trim().replace(/\s+/g, ' ')
}

type Index = {
  length: number
  orders: Partial<Record<PlaylistSort, number[]>>
  words?: string[]
  last?: { sort: PlaylistSort; query: string; matches: number[] }
}

// Edits and reorders replace the items array. Discard its keys when the playlist leaves the cache.
const indexes = new WeakMap<readonly PlaylistItem[], Index>()
// Weak references to recently indexed arrays let non-ordering patches (likes, ratings, availability)
// reuse computed sort orders and search text without retaining evicted playlists.
const recent: WeakRef<readonly PlaylistItem[]>[] = []
const MAX_RECENT = 8

function sameOrderInputs(a: readonly PlaylistItem[], b: readonly PlaylistItem[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (left === right) continue
    if (
      left.itemId !== right.itemId
      || left.addedAt !== right.addedAt
      || left.track.id !== right.track.id
      || left.track.title !== right.track.title
      || left.track.artistCredit !== right.track.artistCredit
      || (left.track.album?.title ?? '') !== (right.track.album?.title ?? '')
      || left.track.durationMs !== right.track.durationMs
      || (left.track.disc ?? 0) !== (right.track.disc ?? 0)
      || (left.track.position ?? 0) !== (right.track.position ?? 0)
    ) {
      return false
    }
  }
  return true
}

function findReusableIndex(items: readonly PlaylistItem[]): Index | null {
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const candidate = recent[i]!.deref()
    if (!candidate) {
      recent.splice(i, 1)
      continue
    }
    const existing = indexes.get(candidate)
    if (!existing || existing.length !== candidate.length) {
      recent.splice(i, 1)
      continue
    }
    if (sameOrderInputs(items, candidate)) {
      recent.splice(i, 1)
      recent.push(new WeakRef(items))
      indexes.set(items, existing)
      return existing
    }
  }
  return null
}

function rememberItems(items: readonly PlaylistItem[]): void {
  recent.push(new WeakRef(items))
  if (recent.length > MAX_RECENT) recent.shift()
}

function orderBy(items: readonly PlaylistItem[], sort: PlaylistSort): number[] {
  const order = items.map((_, i) => i)
  // Array.sort is stable: equal songs stay in their original playlist order.
  if (sort === 'custom') return order
  if (sort === 'added') return order.sort((a, b) => items[b].addedAt.localeCompare(items[a].addedAt))
  if (sort === 'duration') return order.sort((a, b) => items[a].track.durationMs - items[b].track.durationMs)

  // Strip articles once per song, not on each comparison. Artist ties use the unmodified album title.
  const keys = items.map(({ track }) => sortable(sort === 'title' ? track.title : sort === 'artist' ? track.artistCredit : track.album?.title ?? ''))
  return order.sort((a, b) => {
    const byName = collator.compare(keys[a], keys[b])
    if (byName || sort === 'title') return byName
    const left = items[a].track
    const right = items[b].track
    return (sort === 'artist' && collator.compare(left.album?.title ?? '', right.album?.title ?? ''))
      || (left.disc ?? 0) - (right.disc ?? 0) || (left.position ?? 0) - (right.position ?? 0)
  })
}

/**
 * Original item positions for play, selection and removal. Filtering an already sorted
 * list preserves its order. Extending a query can only remove matches, so most keystrokes
 * need to check just the previous results.
 */
export function playlistOrder(items: readonly PlaylistItem[], query: string, sort: PlaylistSort): number[] {
  let index = indexes.get(items)
  if (!index || index.length !== items.length) {
    index = findReusableIndex(items) ?? undefined
    if (!index) {
      index = { length: items.length, orders: {} }
      indexes.set(items, index)
      rememberItems(items)
    }
  }
  const order = index.orders[sort] ??= orderBy(items, sort)
  const key = playlistQueryKey(query)
  if (!key) return order.slice()
  const { last } = index
  if (last?.sort === sort && last.query === key) return last.matches.slice()
  const base = last?.sort === sort && key.startsWith(last.query) ? last.matches : order
  const words = index.words ??= items.map(({ track }) => searchText(`${track.title} ${track.artistCredit} ${track.album?.title ?? ''}`))
  const tokens = key.split(' ')
  const matches = base.filter(i => tokens.every(token => words[i].includes(token)))
  index.last = { sort, query: key, matches }
  return matches.slice()
}
