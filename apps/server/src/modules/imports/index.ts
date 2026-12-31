import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Id } from '@squirmy/contracts'
import { and, eq, inArray, lt } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { imports } from '../../database/schema.js'
import { enqueue, findJob, schedule } from '../../jobs/index.js'
import { AppError } from '../../lib/errors.js'
import type { ServerModule } from '../types.js'
import { startInbox, stopInbox } from './inbox.js'
import { failureMessage, ImportFailure, markFailed, processImport, type ImportProcessJob } from './process.js'
import { importsRoutes } from './routes.js'
import { failImport } from './service.js'
import { stagingRoot } from './staging.js'

export { addImportFile, commitImport, createImport, failImport, getImport, importCopies } from './service.js'
export { refileImport } from './process.js'

const retryLimit = 3
/** How long a run stays with files that wait for nothing but matching, which mostly takes a moment. */
const leaveMatchingAfterMs = 1000
/** The longest an import left to matching waits before it is looked at again; the waits double up to it. */
const matchingWaitMaxSeconds = 60
/** Imports that receive nothing for this long are expired. */
const receivingMaxAgeMs = 24 * 60 * 60_000
/** Staging folders without a live import are removed once they are this old. */
const orphanMinAgeMs = 60 * 60_000

/**
 * Expires imports stuck in `receiving`, re-queues `processing` ones whose job was lost,
 * and removes staging folders no live import owns.
 */
export async function sweepImports(now = Date.now()) {
  const stale = await db.select({ id: imports.id }).from(imports)
    .where(and(eq(imports.status, 'receiving'), lt(imports.updatedAt, new Date(now - receivingMaxAgeMs))))
  for (const { id } of stale) {
    await failImport(id, 'Expired: no files arrived for a day').catch((error: unknown) => {
      if (!(error instanceof AppError)) throw error
    })
  }
  for (const { id } of await db.select({ id: imports.id }).from(imports).where(eq(imports.status, 'processing'))) {
    const held = await findJob('imports.process', `${id}:0`) ?? await findJob('imports.process', `${id}:1`)
    if (!held) await enqueue('imports.process', { importId: id }, { singletonKey: id, priority: -5 })
  }
  const names = (await readdir(stagingRoot()).catch(() => [])).filter((name) => Id.safeParse(name).success)
  const live = new Set((names.length === 0 ? [] : await db.select({ id: imports.id }).from(imports)
    .where(and(inArray(imports.id, names), inArray(imports.status, ['receiving', 'processing'])))).map((row) => row.id))
  for (const name of names) {
    if (live.has(name)) continue
    const folder = path.join(stagingRoot(), name)
    const info = await stat(folder).catch(() => null)
    if (info && now - info.mtimeMs > orphanMinAgeMs) await rm(folder, { recursive: true, force: true })
  }
}

/**
 * Imports: web uploads, the inbox folder and (through the service functions exported
 * here) acquisition deliveries. Jobs:
 *   imports.process  { importId }  takes a committed import into the library
 *   imports.sweep    {}            expiry, lost jobs and orphaned staging folders
 */
export const importsModule: ServerModule = {
  name: 'imports',
  routes: importsRoutes,
  async jobs(jobs) {
    // Identification waits on the library pipeline and filing may copy across file
    // systems, so a run can take hours; a second run of one import waits on its lock.
    // Runs mostly wait, and an on-demand track plays only once its import runs: playing an
    // album fetches the current track and the next two at once, so they must not queue.
    // Matching asks MusicBrainz, which can be slow or down for minutes while the files already
    // play, so an import with nothing else left gives its place up and is looked at again
    // behind newer ones. Two alternating keys: this run still holds its own.
    jobs.define<ImportProcessJob>('imports.process', { concurrency: 4, retryLimit, timeoutSeconds: 6 * 60 * 60 }, async ({ importId, turn = 0 }, { attempt, signal }) => {
      try {
        const left = await processImport(importId, { signal, leaveMatchingAfterMs: turn === 0 ? leaveMatchingAfterMs : 0 })
        if (left === 'matching') {
          await enqueue<ImportProcessJob>('imports.process', { importId, turn: turn + 1 }, {
            singletonKey: `${importId}:${(turn + 1) % 2}`, startAfter: Math.min(matchingWaitMaxSeconds, 2 ** (turn + 1)), priority: -5,
          })
        }
      } catch (error) {
        if (signal.aborted) return
        if (!(error instanceof ImportFailure) && attempt <= retryLimit) throw error
        await markFailed(importId, failureMessage(error))
      }
    })
    jobs.define('imports.sweep', { retryLimit: 1 }, async () => {
      await sweepImports()
    })
    await schedule('imports.sweep', '*/15 * * * *')
  },
  async start({ role }) {
    if (role === 'api') return
    await enqueue('imports.sweep', {}, { singletonKey: 'sweep' })
    startInbox()
  },
  async stop() {
    await stopInbox()
  },
}
