/**
 * Runs the cold-storage provider. Started by hand it is configured by environment variables:
 *
 *   COLD_STORAGE_DIR              folder of audio files (required)
 *   COLD_STORAGE_SECRET           shared secret, at least 8 characters (required)
 *   COLD_STORAGE_NAME             name shown in the server (default "Cold storage")
 *   COLD_STORAGE_RESCAN_MINUTES   how often to look for new files (default 60, 0 to never)
 *   COLD_STORAGE_MAX_CONCURRENT   deliveries at once (default 2)
 *   PORT                          port to listen on (default 4800)
 *   HOST                          address to listen on (default 0.0.0.0)
 *
 * Started by the desktop app (`SQUIRMY_ADAPTER_MANAGED=1`) it takes the secret from
 * `SQUIRMY_ADAPTER_SECRET`, ignores the `COLD_STORAGE_*` variables, and waits for the server
 * to send the folder with `PUT /settings`.
 */
import { adapterEnvironment, stopOnShutdown } from '@squirmy/provider-kit'
import { createColdStorage } from './index.js'

const env = process.env
const adapter = adapterEnvironment(env)
const folder = adapter.managed ? undefined : env.COLD_STORAGE_DIR
const secret = adapter.managed ? adapter.secret : env.COLD_STORAGE_SECRET
if (!secret || secret.length < 8 || (!adapter.managed && !folder)) {
  console.error(adapter.managed
    ? 'SQUIRMY_ADAPTER_SECRET is missing or shorter than 8 characters.'
    : 'Set COLD_STORAGE_DIR and COLD_STORAGE_SECRET (at least 8 characters).')
  process.exit(1)
}

const provider = createColdStorage({
  folder,
  secret,
  name: adapter.managed ? undefined : env.COLD_STORAGE_NAME,
  maxConcurrent: !adapter.managed && env.COLD_STORAGE_MAX_CONCURRENT ? Number(env.COLD_STORAGE_MAX_CONCURRENT) : undefined,
  rescanMinutes: Number(env.COLD_STORAGE_RESCAN_MINUTES ?? 60),
})
if (folder) {
  const started = Date.now()
  const { files } = await provider.index.scan()
  console.log(`Indexed ${files} files in ${folder} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
}
const url = await provider.listen(adapter.port ?? 4800, adapter.host ?? '0.0.0.0')
console.log(`Cold storage listening on ${url}`)

stopOnShutdown(() => provider.close(), { managed: adapter.managed })
