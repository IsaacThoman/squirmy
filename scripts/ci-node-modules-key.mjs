// Computes a deterministic path+content hash for CI node_modules caching.
// Hashing both normalized relative paths and file contents ensures that editing,
// adding, removing, or moving/renaming workspace manifests, vendored `file:`
// dependencies, `.npmrc`, or patches invalidates the cache instead of masking
// stale lockfiles or broken workspace links.
import { createHash } from 'node:crypto'
import { existsSync, globSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const codepointSort = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const toPosix = p => p.split(path.sep).join('/')

function extractFileDeps(value, out) {
  if (typeof value === 'string') {
    if (value.startsWith('file:')) out.push(value.slice('file:'.length))
    return
  }
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) extractFileDeps(child, out)
  }
}

function collectManifestFileDeps(manifest) {
  const specs = []
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides']) {
    if (manifest[field]) extractFileDeps(manifest[field], specs)
  }
  return specs
}

function collectTreeFiles(repoRoot, targetPath, files, missing) {
  if (!existsSync(targetPath)) {
    missing.add(toPosix(path.relative(repoRoot, targetPath)))
    return
  }
  const stat = statSync(targetPath)
  if (stat.isFile()) {
    files.add(toPosix(path.relative(repoRoot, targetPath)))
    return
  }
  if (!stat.isDirectory()) return
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    collectTreeFiles(repoRoot, path.join(targetPath, entry.name), files, missing)
  }
}

/**
 * Discovers every file path that can affect `npm clean-install` for the given scope.
 * Returns sorted POSIX relative paths `{ files, missing }`.
 */
export function collectInstallInputs(repoRoot = defaultRoot, {
  cacheScope = 'all',
  ignoreScripts = 'false',
} = {}) {
  const files = new Set()
  const missing = new Set()

  const rootManifestPath = path.join(repoRoot, 'package.json')
  const rootManifest = JSON.parse(readFileSync(rootManifestPath, 'utf8'))
  files.add('package.json')
  if (existsSync(path.join(repoRoot, 'package-lock.json'))) files.add('package-lock.json')
  if (existsSync(path.join(repoRoot, '.npmrc'))) files.add('.npmrc')

  for (const spec of collectManifestFileDeps(rootManifest)) {
    collectTreeFiles(repoRoot, path.resolve(repoRoot, spec), files, missing)
  }

  if (cacheScope !== 'root') {
    for (const pattern of rootManifest.workspaces ?? []) {
      const manifestGlob = `${pattern.replace(/\/+$/, '')}/package.json`
      for (const relManifest of globSync(manifestGlob, { cwd: repoRoot }).sort(codepointSort)) {
        const normalized = toPosix(relManifest)
        files.add(normalized)
        const manifestDir = path.dirname(path.join(repoRoot, relManifest))
        const manifest = JSON.parse(readFileSync(path.join(repoRoot, relManifest), 'utf8'))
        for (const spec of collectManifestFileDeps(manifest)) {
          collectTreeFiles(repoRoot, path.resolve(manifestDir, spec), files, missing)
        }
      }
    }
  }

  if (cacheScope !== 'root' || ignoreScripts !== 'true') {
    const patchesDir = path.join(repoRoot, 'patches')
    if (existsSync(patchesDir)) collectTreeFiles(repoRoot, patchesDir, files, missing)
  }

  return {
    files: [...files].sort(codepointSort),
    missing: [...missing].sort(codepointSort),
  }
}

/** Computes a 32-hex-char SHA-256 cache key suffix over install flags + (path, content) pairs. */
export function computeNodeModulesKeyHash(repoRoot = defaultRoot, options = {}) {
  const cacheScope = options.cacheScope ?? 'all'
  const installArgs = options.installArgs ?? ''
  const ignoreScripts = options.ignoreScripts ?? 'false'
  const rebuildPackages = options.rebuildPackages ?? ''
  const skipElectronDownload = options.skipElectronDownload ?? 'false'

  const { files, missing } = collectInstallInputs(repoRoot, { cacheScope, ignoreScripts })
  const hash = createHash('sha256')
  hash.update(JSON.stringify([
    cacheScope,
    installArgs,
    ignoreScripts,
    rebuildPackages,
    skipElectronDownload,
  ]))
  hash.update('\0')

  for (const relPath of files) {
    hash.update(relPath)
    hash.update('\0')
    hash.update(readFileSync(path.join(repoRoot, relPath)))
    hash.update('\0')
  }
  for (const missingPath of missing) {
    hash.update('missing:')
    hash.update(missingPath)
    hash.update('\0')
  }
  return hash.digest('hex').slice(0, 32)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(computeNodeModulesKeyHash(defaultRoot, {
    cacheScope: process.env.CACHE_SCOPE ?? 'all',
    installArgs: process.env.INSTALL_ARGS ?? '',
    ignoreScripts: process.env.IGNORE_SCRIPTS ?? 'false',
    rebuildPackages: process.env.REBUILD_PACKAGES ?? '',
    skipElectronDownload: process.env.SKIP_ELECTRON_DOWNLOAD ?? 'false',
  }))
}
