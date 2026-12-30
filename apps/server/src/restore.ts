import { createReadStream } from 'node:fs'
import { ZodError } from 'zod'
import { getConfig } from './config.js'
import { restoreBackup } from './modules/admin/backup/restore.js'

/**
 * Restores a backup while the server is stopped (docs/server/backup.md):
 *
 *   node dist/restore.js [--replace] [archive.tar.gz]     without a file, from standard input
 *
 * A command rather than an admin page: the archive's SQL runs in the database, where in the
 * Docker setup Squirmy's user is a superuser, and the server cannot replace the database and the
 * key it is running on.
 */
const args = process.argv.slice(2)
const replace = args.includes('--replace')
const files = args.filter(arg => arg !== '--replace')

if (files.length > 1 || files[0]?.startsWith('-') || (files.length === 0 && process.stdin.isTTY)) {
  console.error('Usage: restore.js [--replace] [squirmy-backup.tar.gz]\nWithout a file the backup is read from standard input.')
  process.exit(2)
}

try {
  const source = files[0] ? createReadStream(files[0]) : process.stdin
  await restoreBackup(source, { config: getConfig(), replace, log: line => console.info(line) })
  console.info('Restored. Start Squirmy again.')
  process.exit(0)
} catch (error) {
  console.error(`Not restored: ${error instanceof ZodError ? error.issues.map(issue => issue.message).join(', ') : (error as Error).message}`)
  process.exit(1)
}
