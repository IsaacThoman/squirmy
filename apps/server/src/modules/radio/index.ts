import { schedule } from '../../jobs/index.js'
import type { ServerModule } from '../types.js'
import { radioRoutes } from './routes.js'
import { pruneSimilarMixes } from './similar-mixes.js'

export { becauseYouListened, type BecauseYouListened } from './because.js'
export { listMixes, makeMixes, mixSummaries, saveMixes } from './mixes.js'
export { canStartArtistRadio } from './radio.js'
export { listStations } from './presets.js'
export { isRequester } from './ranking.js'
export { similarArtists, type SimilarArtist } from './similar.js'

/**
 * Autoplay suggestions (the `suggestAutoplay` seam in `suggest.ts`), radios started from a
 * track or an artist, the mixes made for each user (`mixes.ts`, made daily by catalog's
 * `catalog.home-picks` job) and the Similar songs mixes made from a song or an album when the
 * user opens one (`similar-mixes.ts`). See `ranking.ts` for how tracks are chosen.
 *
 *   radio.similar-mixes-prune  daily at 05:30: deletes Similar songs mixes not opened in 30 days
 */
export const radioModule: ServerModule = {
  name: 'radio',
  routes: radioRoutes,
  async jobs(registry) {
    registry.define('radio.similar-mixes-prune', { retryLimit: 1 }, async () => {
      await pruneSimilarMixes()
    })
    await schedule('radio.similar-mixes-prune', '30 5 * * *')
  },
}
