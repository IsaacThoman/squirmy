import { enqueue, schedule } from '../../jobs/index.js'
import type { ServerModule } from '../types.js'
import { evictCache } from './evict.js'
import { reconcileManagedAtStart } from './managed.js'
import { fetchHoldingCover, runHoldingsSync, type HoldingArtworkJob, type HoldingsSyncJob } from './holdings-sync.js'
import { announceHoldingRetry, finishDelivery, startJob, sweepJobs, type FinishJob, type HoldingRetryJob, type StartJob } from './jobs.js'
import { startOutcomes, stopOutcomes } from './outcomes.js'
import { repairDeliveries } from './repair.js'
import { checkProviders } from './providers.js'
import { resetResolveQueue, runResolveJob, type ResolveJob } from './resolve.js'
import { acquisitionRoutes } from './routes.js'
import { runServeJob, stopProviderServer, type ServeJob } from './server-jobs.js'
import { invalidateProviderServerSettings } from './server-settings.js'

/**
 * Acquisition providers: on-demand fetching of music the server does not have, through
 * operator-run services that speak docs/provider-protocol.md. Off until an admin adds a
 * provider. Jobs:
 *   acquisition.resolve  { providerId, recordingIds }  checks what a provider has before playback
 *   acquisition.start    { jobId }                     picks an offer and hands it to the provider
 *   acquisition.finish   { jobId }                     waits for the delivery's import and checks it
 *   acquisition.sweep    {}                            timeouts, quiet providers, restart recovery
 *   acquisition.check    {}                            asks enabled providers for their capabilities, noticing new versions
 *   acquisition.holdings-sync { providerId }           makes the collection follow what a provider holds
 *   acquisition.holding-artwork { albumId }            the cover a provider lists for an album it holds
 *   acquisition.holding-retry { fileId }               says a holding plays again once a failed fetch's wait is over
 *   acquisition.repair   {}                            deliveries that are not on the album they were requested from
 *   acquisition.evict    {}                            deletes least recently played unpinned cached files over the cache limit
 */
export const acquisitionModule: ServerModule = {
  name: 'acquisition',
  routes: acquisitionRoutes,
  async jobs(jobs) {
    jobs.define<ResolveJob>('acquisition.resolve', { concurrency: 2, retryLimit: 1, timeoutSeconds: 120 }, runResolveJob)
    jobs.define<StartJob>('acquisition.start', { concurrency: 4, timeoutSeconds: 300 }, async ({ jobId, attempt, upcoming }) => startJob(jobId, attempt, upcoming))
    // Waits on the import, which waits on identification: allow as long as that may take.
    jobs.define<FinishJob>('acquisition.finish', { concurrency: 4, timeoutSeconds: 3 * 60 * 60 }, async ({ jobId, heard }, { signal }) => {
      try {
        await finishDelivery(jobId, signal, { leaveOnceReady: true, heard })
      } catch (error) {
        if (signal.aborted) return
        throw error
      }
    })
    jobs.define<ServeJob>('acquisition.serve', { concurrency: 8, retryLimit: 0, timeoutSeconds: 15 * 60 }, runServeJob)
    jobs.define('acquisition.sweep', { retryLimit: 1 }, async () => sweepJobs())
    jobs.define('acquisition.check', { retryLimit: 0, timeoutSeconds: 5 * 60 }, async () => checkProviders())
    // One run reads a whole listing; an interrupted one continues from its saved cursor.
    jobs.define<HoldingsSyncJob>('acquisition.holdings-sync', { concurrency: 2, retryLimit: 2, timeoutSeconds: 60 * 60 }, runHoldingsSync)
    jobs.define<HoldingArtworkJob>('acquisition.holding-artwork', { concurrency: 2, retryLimit: 2, timeoutSeconds: 120 }, fetchHoldingCover)
    jobs.define<HoldingRetryJob>('acquisition.holding-retry', { retryLimit: 1, timeoutSeconds: 60 }, announceHoldingRetry)
    jobs.define('acquisition.repair', { retryLimit: 1, timeoutSeconds: 30 * 60 }, async () => {
      await repairDeliveries()
    })
    jobs.define('acquisition.evict', { retryLimit: 1, timeoutSeconds: 30 * 60 }, async () => {
      await evictCache()
    })
    await schedule('acquisition.sweep', '* * * * *')
    await schedule('acquisition.check', '*/5 * * * *')
    await schedule('acquisition.evict', '17 * * * *')
    await schedule('acquisition.repair', '25 4 * * *')
  },
  async start({ role }) {
    // Not awaited: the desktop app may still be starting adapters, and the server must not wait for them.
    if (role !== 'worker') void reconcileManagedAtStart()
    if (role !== 'worker') await startOutcomes()
    if (role === 'api') return
    await enqueue('acquisition.sweep', {}, { singletonKey: 'sweep' })
    await enqueue('acquisition.check', {}, { singletonKey: 'check' })
    await enqueue('acquisition.repair', {}, { singletonKey: 'repair' })
  },
  async stop() {
    resetResolveQueue()
    stopProviderServer()
    invalidateProviderServerSettings()
    await stopOutcomes()
  },
}
