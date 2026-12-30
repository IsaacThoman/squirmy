import type { ServerModule } from '../types.js'
import { clearUnfinishedBackups, stopBackup } from './backup/create.js'
import { adminRoutes } from './routes.js'

export const adminModule: ServerModule = {
  name: 'admin',
  routes: adminRoutes,
  // Only the API process makes backups; a worker must not clear one it is making.
  start: ({ role }) => (role === 'worker' ? undefined : clearUnfinishedBackups()),
  stop: stopBackup,
}
