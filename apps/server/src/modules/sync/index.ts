import { SyncChangesQuery, SyncRowsRequest, SyncSnapshotQuery, SyncTracksRequest, type SyncChanges, type SyncRows, type SyncSnapshotPage, type SyncTracks } from '@squirmy/contracts'
import { schedule } from '../../jobs/index.js'
import { requireUser } from '../../lib/auth.js'
import type { ServerModule } from '../types.js'
import { changes } from './changes.js'
import { pruneSyncLog } from './log.js'
import { syncRows, syncTracks } from './rows.js'
import { snapshot } from './snapshot.js'

export const syncModule: ServerModule = {
  name: 'sync',
  async routes(app) {
    app.get('/sync/snapshot', async (request): Promise<SyncSnapshotPage> => {
      const user = requireUser(request)
      return snapshot(user.id, SyncSnapshotQuery.parse(request.query).cursor)
    })
    app.get('/sync/changes', async (request): Promise<SyncChanges> => {
      const user = requireUser(request)
      return changes(user.id, SyncChangesQuery.parse(request.query))
    })
    app.post('/sync/tracks', async (request): Promise<SyncTracks> => {
      const user = requireUser(request)
      return syncTracks(user.id, SyncTracksRequest.parse(request.body).keys)
    })
    app.post('/sync/rows', async (request): Promise<SyncRows> => {
      const user = requireUser(request)
      return syncRows(user.id, SyncRowsRequest.parse(request.body))
    })
  },
  async jobs(registry) {
    registry.define('sync.prune', {}, pruneSyncLog)
    await schedule('sync.prune', '20 4 * * *')
  },
}
