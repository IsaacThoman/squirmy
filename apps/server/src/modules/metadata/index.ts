import { schedule } from '../../jobs/index.js'
import { pruneHttpCache } from '../../lib/http.js'
import type { ServerModule } from '../types.js'

/**
 * Clients for external metadata services. Each checks its switch or key in the server
 * settings and returns null or an empty list when it is off, and never throws for "not
 * found". Other modules import them from here, e.g. `musicbrainz.getRelease(mbid)`.
 */
export * as acoustid from './acoustid.js'
export * as coverart from './coverart.js'
export * as deezer from './deezer.js'
export * as fanart from './fanart.js'
export { downloadImage, fetchImage, imageSourceEnabled } from './images.js'
export * as lastfm from './lastfm.js'
export * as listenbrainz from './listenbrainz.js'
export * as lrclib from './lrclib.js'
export * as musicbrainz from './musicbrainz.js'
export * as wikidata from './wikidata.js'

/** Metadata clients and the daily `http_cache` expiry prune job. */
export const metadataModule: ServerModule = {
  name: 'metadata',
  async jobs(jobs) {
    jobs.define('metadata.prune-cache', { retryLimit: 1 }, async () => {
      await pruneHttpCache()
    })
    await schedule('metadata.prune-cache', '15 4 * * *')
  },
}
