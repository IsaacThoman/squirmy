import { schedule } from '../../jobs/index.js'
import type { ServerModule } from '../types.js'
import { runDueCustomMixes } from './custom-mixes.js'
import { prunePresetMixes } from './preset-mixes.js'
import { radioRoutes } from './routes.js'
import { pruneSimilarMixes } from './similar-mixes.js'

export { openArtistMix, savedArtistMixIds } from './artist-mixes.js'
export { becauseYouListened } from './because.js'
export {
  createCustomMix,
  deleteCustomMix,
  isCustomMixTasteExcluded,
  listCustomMixRuns,
  listCustomMixes,
  previewCustomMix,
  refreshCustomMix,
  restoreCustomMixRun,
  runDueCustomMixes,
  snapshotMixToPlaylist,
  updateCustomMix,
} from './custom-mixes.js'
export { computeNextRunAt } from './custom-schedule.js'
export { homeMixId, homeMixIds, homeMixSummaryOf, homeMostPlayedQuery, mixOwnedByUser, mostPlayedWindowFor, type HomeMixSlug } from './home-mixes.js'
export { listMixes, makeMixes, mixSummaries, savedLiveMixTrackIds, savedMixCollectionRows, savedMixTrackRefs, savedStoredMixTrackIds, saveMixes, storedMixDetails, userMixExists } from './mixes.js'
export { buildMadeForYou, discoverMixes, madeForYouMixes, openPresetMix, prunePresetMixes, searchMixesForQuery, type ArtistSearchCandidate, type MadeForYouMix, type MixSearchResult } from './preset-mixes.js'
export { isRequester } from './ranking.js'
export { guestSimilarMix } from './similar-mixes.js'
export { similarArtists } from './similar.js'
export { clearSonicQuantilesCache } from './sonic.js'

/**
 * Autoplay suggestions (the `suggestAutoplay` seam in `suggest.ts`), the mixes made for each
 * user (`mixes.ts`, made daily by catalog's `catalog.home-picks` job), Similar songs mixes
 * (`similar-mixes.ts`), and user-created custom mixes (`custom-mixes.ts`). See `ranking.ts`
 * for how tracks are chosen.
 *
 *   radio.similar-mixes-prune  daily at 05:30: deletes Similar songs mixes not opened in 30 days
 *   radio.custom-mixes-sweep   every 15 minutes: refreshes custom mixes whose `next_run_at` is due
 */
export const radioModule: ServerModule = {
  name: 'radio',
  routes: radioRoutes,
  async jobs(registry) {
    registry.define('radio.similar-mixes-prune', { retryLimit: 1 }, async () => {
      await pruneSimilarMixes()
      await prunePresetMixes()
    })
    registry.define('radio.custom-mixes-sweep', { retryLimit: 1 }, async () => {
      await runDueCustomMixes()
    })
    await schedule('radio.similar-mixes-prune', '30 5 * * *')
    await schedule('radio.custom-mixes-sweep', '*/15 * * * *')
  },
}
