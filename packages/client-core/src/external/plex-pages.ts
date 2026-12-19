import type { Page, PageQuery } from '@squirmy/contracts'
import { ApiError, type CallOptions } from '../api/unvalidated.js'
import { mapWithConcurrency } from './helpers.js'
import type { PlexApi } from './plex-api.js'
import { ratingKey, type PlexItem } from './plex-metadata.js'

type Filters = Record<string, number | string | boolean | undefined>
export const missing = () => new ApiError(404, 'not_found', 'This item is no longer available on Plex.')

/** Optional Plex endpoints can be absent for a library without music analysis. */
export function optional(error: unknown) {
  if (error instanceof ApiError && [400, 403, 404, 405, 501].includes(error.status)) return []
  throw error
}

export function plexPages({ call }: PlexApi) {
  async function metadata(keys: string[], opts?: CallOptions) {
    const unique = [...new Set(keys)]
    if (unique.length === 0) return []
    const batches: string[] = []
    for (let i = 0; i < unique.length; i += 80) {
      batches.push(unique.slice(i, i + 80).map(encodeURIComponent).join(','))
    }
    const pages = await mapWithConcurrency(batches, 4, async batch => {
      try {
        const page = await call('/library/metadata/' + batch, {}, opts)
        return page.Metadata ?? []
      } catch (error) {
        // A batch containing only deleted items can return 404.
        if (error instanceof ApiError && error.status === 404) return []
        throw error
      }
    })
    return pages.flat()
  }

  async function page<T>(path: string, filters: Filters, map: (row: PlexItem) => T, query: Partial<PageQuery> = {}, opts?: CallOptions): Promise<Page<T> & { total: number }> {
    const offset = Number(query.cursor) || 0
    const result = await call(path, { ...filters, 'X-Plex-Container-Start': offset, 'X-Plex-Container-Size': query.limit ?? 50 }, opts)
    const rows = result.Metadata ?? result.Directory ?? []
    const total = result.totalSize ?? offset + rows.length
    const next = offset + rows.length
    // Plex's sortable section endpoint omits leafCount on albums. Fill just
    // the missing counts in a batch without changing the section's order.
    const missingCounts = rows.filter(row => row.type === 'album' && row.leafCount === undefined)
    if (missingCounts.length) {
      const details = await metadata(missingCounts.map(ratingKey), opts).catch(optional)
      const counts = new Map(details.map(row => [ratingKey(row), row.leafCount]))
      for (const row of missingCounts) row.leafCount = counts.get(ratingKey(row))
    }
    return { items: rows.map(map), nextCursor: rows.length && next < total ? String(next) : null, total }
  }

  async function all(path: string, filters: Filters = {}, opts?: CallOptions) {
    const items: PlexItem[] = []
    let cursor: string | undefined
    do {
      const result = await page(path, filters, row => row, { cursor, limit: 500 }, opts)
      items.push(...result.items)
      cursor = result.nextCursor ?? undefined
    } while (cursor)
    return items
  }

  async function item(path: string, type: string, opts?: CallOptions) {
    const row = (await call(path, { includeGuids: 1 }, opts)).Metadata?.[0]
    if (!row || row.type !== type) throw missing()
    return row
  }
  return { page, all, item, metadata }
}
export type PlexPages = ReturnType<typeof plexPages>
