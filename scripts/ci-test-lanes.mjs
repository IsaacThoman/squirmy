// Single source of truth for splitting `npm test` across parallel CI runners.
// Verifies on every invocation that every workspace package with a `test` script
// is assigned to exactly one lane (no omissions, no duplicates), including any
// workspace added in the future.
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSubsetTaskGraph, discoverWorkspaces, runTaskGraph } from './run-workspaces.mjs'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const MAX_BUILD_CONCURRENCY = 4
export const PREREQ_BUILD_WORKSPACES = [
  '@squirmy/contracts',
  '@squirmy/client-core',
  '@squirmy/provider-kit',
  '@squirmy/adapter-mock',
  '@squirmy/adapter-cold-storage',
  '@squirmy/speaker',
]

export const LANES = {
  server: {
    // Requires Postgres, ffmpeg and fpcalc.
    sharded: '@squirmy/server',
    // Both adapters invoke ffmpeg in their test suites; run on the final server shard.
    extraOnLastShard: ['@squirmy/adapter-cold-storage', '@squirmy/adapter-mock'],
    builds: ['build:packages', 'build:adapters', 'build:speaker'],
    parallelBuildWorkspaces: PREREQ_BUILD_WORKSPACES,
  },
  web: {
    // Keep `workspaces` intact for downstream workspace coverage and routing contracts.
    workspaces: ['@squirmy/web'],
    // Runs once on the final (lighter) shard after Vitest's native `--shard` pass.
    zoneScriptOnLastShard: 'test:zones',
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
    parallelBuildWorkspaces: PREREQ_BUILD_WORKSPACES,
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

/** Parses `--shard <index>/<total>` (or `--shard=<index>/<total>`) from lane CLI args. */
export function parseShardArg(laneArgs, { required = false } = {}) {
  if (laneArgs.length === 0) {
    if (required) {
      throw new Error('Missing required --shard <index>/<total> argument (e.g. --shard 1/3).')
    }
    return null
  }
  if (laneArgs.length === 2 && laneArgs[0] === '--shard') {
    return parseShardSpec(laneArgs[1])
  }
  if (laneArgs.length === 1 && laneArgs[0].startsWith('--shard=')) {
    return parseShardSpec(laneArgs[0].slice('--shard='.length))
  }
  throw new Error(`Unexpected arguments "${laneArgs.join(' ')}"; expected --shard <index>/<total>.`)
}

/**
 * Builds the npm commands for a sharded `@squirmy/web` lane run.
 * Uses Vitest's native `--shard` so all discovered test files and projects stay owned by Vitest,
 * and runs `test:zones` once on the final (lighter) shard.
 */
export function buildWebShardCommands(index, total, config = LANES.web) {
  const workspaces = config.workspaces ?? []
  if (workspaces.length !== 1) {
    throw new Error(`Sharded web lane requires exactly one workspace, got ${workspaces.length}.`)
  }
  const [workspace] = workspaces
  const commands = [['exec', '--no', '-w', workspace, '--', 'vitest', 'run', `--shard=${index}/${total}`]]
  if (index === total && config.zoneScriptOnLastShard) {
    commands.push(['run', config.zoneScriptOnLastShard, '-w', workspace])
  }
  return commands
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

/** Caps prerequisite build parallelism at `min(availableParallelism(), 4)`. */
export function resolveBuildConcurrency(available = os.availableParallelism()) {
  const parsed = Math.floor(Number(available))
  return Math.min(Number.isFinite(parsed) && parsed >= 1 ? parsed : 1, MAX_BUILD_CONCURRENCY)
}

/** Runs the exact prerequisite workspace build subset via `scripts/run-workspaces.mjs`. */
export async function runPrerequisiteBuilds(
  workspaceNames,
  { repoRoot = defaultRoot, concurrency = resolveBuildConcurrency(), executor, logger = console } = {},
) {
  const tasks = buildSubsetTaskGraph(discoverWorkspaces(repoRoot), workspaceNames)
  const limit = resolveBuildConcurrency(concurrency)
  logger.log(`[ci-test-lanes] Building ${tasks.size} prerequisite workspaces (concurrency=${limit})`)
  const summary = await runTaskGraph(tasks, {
    concurrency: limit,
    rootDir: repoRoot,
    ...(executor ? { executor } : {}),
    logger,
  })
  if (!summary.ok) {
    const failedResult = summary.results.find(result => result.status === 'failed' && result.code !== 0)
    return { ok: false, exitCode: failedResult?.code ?? 1, concurrency: limit, tasks, summary }
  }
  return { ok: true, exitCode: 0, concurrency: limit, tasks, summary }
}

function runNpm(args, cwd) {
  const npmExecPath = process.env.npm_execpath
  const result = npmExecPath
    ? spawnSync(process.execPath, [npmExecPath, ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

async function main() {
  const args = process.argv.slice(2)
  const lane = args[0]

  const { testable } = verifyWorkspaceCoverage(defaultRoot)
  if (lane === '--verify') {
    const serverFiles = discoverServerTestFiles(defaultRoot)
    const prereqTasks = buildSubsetTaskGraph(discoverWorkspaces(defaultRoot), PREREQ_BUILD_WORKSPACES)
    console.log(
      `[ci-test-lanes] Verified ${testable.size} testable workspaces, ${serverFiles.length} server test files, and ${prereqTasks.size} prerequisite builds.`,
    )
    return
  }

  if (!lane || !(lane in LANES)) {
    console.error('Usage: node scripts/ci-test-lanes.mjs <server --shard I/N | web [--shard I/N] | client | --verify>')
    process.exit(2)
  }

  const laneArgs = args.slice(1)
  let shard = null
  if (lane === 'server') {
    shard = parseShardArg(laneArgs, { required: true })
  } else if (lane === 'web') {
    shard = parseShardArg(laneArgs, { required: false })
  } else if (laneArgs.length > 0) {
    throw new Error(`Lane "${lane}" does not accept extra arguments: ${laneArgs.join(' ')}`)
  }

  const config = LANES[lane]
  if (config.parallelBuildWorkspaces) {
    const build = await runPrerequisiteBuilds(config.parallelBuildWorkspaces, { repoRoot: defaultRoot })
    if (!build.ok) process.exit(build.exitCode)
  } else {
    for (const script of config.builds) {
      runNpm(['run', script], defaultRoot)
    }
  }

  if (lane === 'server') {
    const { index, total } = shard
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

  if (lane === 'web' && shard) {
    const { index, total } = shard
    const runsZones = index === total && Boolean(config.zoneScriptOnLastShard)
    console.log(
      `[ci-test-lanes] ${config.workspaces[0]} shard ${index}/${total}: vitest --shard=${index}/${total}` +
      (runsZones ? ` + ${config.zoneScriptOnLastShard}` : ''),
    )
    for (const command of buildWebShardCommands(index, total, config)) {
      runNpm(command, defaultRoot)
    }
    return
  }

  for (const workspace of config.workspaces) {
    runNpm(['test', '-w', workspace], defaultRoot)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
