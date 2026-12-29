// Single source of truth for splitting `npm test` across parallel CI runners.
// Verifies on every invocation that every workspace package with a `test` script
// is assigned to exactly one lane (no omissions, no duplicates), including any
// workspace added in the future.
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const LANES = {
  server: {
    // Requires Postgres, ffmpeg and fpcalc.
    sharded: '@squirmy/server',
    // Both adapters invoke ffmpeg in their test suites; run on the final server shard.
    extraOnLastShard: ['@squirmy/adapter-cold-storage', '@squirmy/adapter-mock'],
    builds: ['build:packages', 'build:adapters', 'build:speaker'],
  },
  web: {
    workspaces: ['@squirmy/web'],
    builds: ['build:packages'],
  },
  client: {
    workspaces: [
      '@squirmy/mobile',
      '@squirmy/client-core',
      '@squirmy/desktop',
      '@squirmy/speaker',
      '@squirmy/contracts',
      '@squirmy/provider-kit',
    ],
    builds: ['build:packages', 'build:adapters', 'build:speaker'],
  },
}

const codepointSort = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Returns every workspace manifest in `repoRoot` that defines a `test` script. */
export function discoverTestableWorkspaces(repoRoot = defaultRoot) {
  const rootManifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  const patterns = rootManifest.workspaces ?? []
  const found = new Map()
  for (const pattern of patterns) {
    const manifestGlob = `${pattern.replace(/\/+$/, '')}/package.json`
    for (const relManifest of globSync(manifestGlob, { cwd: repoRoot }).sort(codepointSort)) {
      const manifest = JSON.parse(readFileSync(path.join(repoRoot, relManifest), 'utf8'))
      if (manifest.scripts?.test) {
        found.set(manifest.name, path.dirname(relManifest).split(path.sep).join('/'))
      }
    }
  }
  return found
}

/** Verifies `lanes` is a complete, disjoint partition of all testable workspaces. */
export function verifyWorkspaceCoverage(repoRoot = defaultRoot, lanes = LANES) {
  const testable = discoverTestableWorkspaces(repoRoot)
  const assignments = [
    ...(lanes.server?.sharded ? [[lanes.server.sharded, 'server']] : []),
    ...(lanes.server?.extraOnLastShard ?? []).map(name => [name, 'server']),
    ...(lanes.web?.workspaces ?? []).map(name => [name, 'web']),
    ...(lanes.client?.workspaces ?? []).map(name => [name, 'client']),
  ]

  const seen = new Map()
  const duplicates = []
  const unknown = []
  for (const [name, lane] of assignments) {
    if (seen.has(name)) duplicates.push(`${name} (${seen.get(name)} and ${lane})`)
    else seen.set(name, lane)
    if (!testable.has(name)) unknown.push(`${name} (${lane})`)
  }
  const missing = [...testable.keys()].filter(name => !seen.has(name)).sort(codepointSort)

  const problems = []
  if (missing.length > 0) {
    problems.push(`Unassigned testable workspace(s): ${missing.join(', ')}. Add each to LANES in scripts/ci-test-lanes.mjs.`)
  }
  if (duplicates.length > 0) problems.push(`Duplicate workspace assignment(s): ${duplicates.join(', ')}.`)
  if (unknown.length > 0) problems.push(`Assigned workspace(s) missing or without a test script: ${unknown.join(', ')}.`)
  if (problems.length > 0) throw new Error(problems.join('\n'))

  return { testable, assignments }
}

/** Discovers server test files matching `apps/server/vitest.config.ts` include/exclude rules. */
export function discoverServerTestFiles(repoRoot = defaultRoot) {
  const serverDir = path.join(repoRoot, 'apps/server')
  if (!existsSync(serverDir)) throw new Error(`Missing server workspace at ${serverDir}`)
  return globSync('src/**/*.test.ts', {
    cwd: serverDir,
    exclude: ['dist/**', 'node_modules/**'],
  })
    .map(file => file.split(path.sep).join('/'))
    .sort(codepointSort)
}

/** Parses `index/total` (1-based) and returns `{ index, total }`. */
export function parseShardSpec(spec) {
  const match = /^(\d+)\/(\d+)$/.exec(spec ?? '')
  if (!match) throw new Error(`Invalid --shard value "${spec ?? ''}"; expected <index>/<total> (e.g. 1/2).`)
  const index = Number(match[1])
  const total = Number(match[2])
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid --shard range "${spec}"; index must be between 1 and total.`)
  }
  return { index, total }
}

/**
 * Deterministically partitions `files` across `total` shards in round-robin order so
 * alphabetically clustered slow modules (`acquisition/`, `catalog-index/`) spread evenly.
 * Asserts the full partition across all shards is complete and disjoint.
 */
export function shardFiles(files, index, total) {
  const sorted = [...files].sort(codepointSort)
  const buckets = Array.from({ length: total }, () => [])
  for (let i = 0; i < sorted.length; i += 1) {
    buckets[i % total].push(sorted[i])
  }
  const flattened = buckets.flat()
  if (flattened.length !== sorted.length || new Set(flattened).size !== sorted.length) {
    throw new Error('Shard partition failed completeness/disjointness invariant.')
  }
  const selected = buckets[index - 1]
  if (selected.length === 0) {
    throw new Error(`Shard ${index}/${total} received 0 test files out of ${sorted.length}.`)
  }
  return selected
}

function runNpm(args, cwd) {
  const npmExecPath = process.env.npm_execpath
  const result = npmExecPath
    ? spawnSync(process.execPath, [npmExecPath, ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function main() {
  const args = process.argv.slice(2)
  const lane = args[0]

  const { testable } = verifyWorkspaceCoverage(defaultRoot)
  if (lane === '--verify') {
    const serverFiles = discoverServerTestFiles(defaultRoot)
    console.log(`[ci-test-lanes] Verified ${testable.size} testable workspaces and ${serverFiles.length} server test files.`)
    return
  }

  if (!lane || !(lane in LANES)) {
    console.error('Usage: node scripts/ci-test-lanes.mjs <server --shard I/N | web | client | --verify>')
    process.exit(2)
  }

  const config = LANES[lane]
  for (const script of config.builds) {
    runNpm(['run', script], defaultRoot)
  }

  if (lane === 'server') {
    const shardFlag = args.indexOf('--shard')
    const shardSpec = shardFlag >= 0 ? args[shardFlag + 1] : undefined
    const { index, total } = parseShardSpec(shardSpec)
    const allFiles = discoverServerTestFiles(defaultRoot)
    const selected = shardFiles(allFiles, index, total)
    console.log(`[ci-test-lanes] ${config.sharded} shard ${index}/${total}: ${selected.length} of ${allFiles.length} test files`)
    runNpm(['test', '-w', config.sharded, '--', ...selected], defaultRoot)
    if (index === total) {
      for (const workspace of config.extraOnLastShard) {
        runNpm(['test', '-w', workspace], defaultRoot)
      }
    }
    return
  }

  for (const workspace of config.workspaces) {
    runNpm(['test', '-w', workspace], defaultRoot)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
