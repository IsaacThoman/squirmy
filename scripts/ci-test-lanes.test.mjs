import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  discoverServerTestFiles,
  LANES,
  parseShardSpec,
  shardFiles,
  verifyWorkspaceCoverage,
} from './ci-test-lanes.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeFixtureRepo(packages) {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-lanes-test-'))
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'fixture',
    workspaces: ['apps/*', 'packages/*'],
  }))
  for (const [relDir, manifest] of Object.entries(packages)) {
    const full = path.join(dir, relDir)
    mkdirSync(full, { recursive: true })
    writeFileSync(path.join(full, 'package.json'), JSON.stringify(manifest))
  }
  return dir
}

describe('ci-test-lanes', () => {
  it('assigns every testable workspace in the repository exactly once', () => {
    const { testable, assignments } = verifyWorkspaceCoverage(repoRoot, LANES)
    assert.ok(testable.size >= 10, `expected at least 10 testable workspaces, got ${testable.size}`)
    assert.equal(assignments.length, testable.size)
  })

  it('rejects an unassigned future workspace with a test script', () => {
    const dir = makeFixtureRepo({
      'apps/server': { name: '@fixture/server', scripts: { test: 'vitest run' } },
      'apps/web': { name: '@fixture/web', scripts: { test: 'vitest run' } },
      'packages/new-lib': { name: '@fixture/new-lib', scripts: { test: 'vitest run' } },
      'packages/no-tests': { name: '@fixture/no-tests', scripts: { build: 'tsc' } },
    })
    try {
      const lanes = {
        server: { sharded: '@fixture/server', extraOnLastShard: [], builds: [] },
        web: { workspaces: ['@fixture/web'], builds: [] },
        client: { workspaces: [], builds: [] },
      }
      assert.throws(() => verifyWorkspaceCoverage(dir, lanes), /Unassigned testable workspace\(s\): @fixture\/new-lib/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects duplicate or missing workspace assignments', () => {
    const dir = makeFixtureRepo({
      'apps/server': { name: '@fixture/server', scripts: { test: 'vitest run' } },
      'apps/web': { name: '@fixture/web', scripts: { test: 'vitest run' } },
    })
    try {
      const duplicate = {
        server: { sharded: '@fixture/server', extraOnLastShard: [], builds: [] },
        web: { workspaces: ['@fixture/web'], builds: [] },
        client: { workspaces: ['@fixture/web'], builds: [] },
      }
      assert.throws(() => verifyWorkspaceCoverage(dir, duplicate), /Duplicate workspace assignment/)

      const stale = {
        server: { sharded: '@fixture/server', extraOnLastShard: [], builds: [] },
        web: { workspaces: ['@fixture/web'], builds: [] },
        client: { workspaces: ['@fixture/deleted'], builds: [] },
      }
      assert.throws(() => verifyWorkspaceCoverage(dir, stale), /missing or without a test script/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('partitions all server test files completely and disjointly across shards', () => {
    const allFiles = discoverServerTestFiles(repoRoot)
    assert.ok(allFiles.length > 200, `expected >200 server test files, got ${allFiles.length}`)

    for (const total of [2, 3]) {
      const seen = new Set()
      const sizes = []
      for (let index = 1; index <= total; index += 1) {
        const part = shardFiles(allFiles, index, total)
        sizes.push(part.length)
        for (const file of part) {
          assert.equal(seen.has(file), false, `duplicate file across shards: ${file}`)
          seen.add(file)
        }
      }
      assert.equal(seen.size, allFiles.length)
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1)
    }
  })

  it('validates shard specifications', () => {
    assert.deepEqual(parseShardSpec('1/2'), { index: 1, total: 2 })
    assert.deepEqual(parseShardSpec('2/2'), { index: 2, total: 2 })
    assert.throws(() => parseShardSpec('0/2'))
    assert.throws(() => parseShardSpec('3/2'))
    assert.throws(() => parseShardSpec('bad'))
  })

  it('guards against apps/server test script or vitest include/exclude drift', () => {
    const serverManifest = JSON.parse(readFileSync(path.join(repoRoot, 'apps/server/package.json'), 'utf8'))
    assert.equal(
      serverManifest.scripts?.test,
      'vitest run',
      'apps/server scripts.test must remain a single `vitest run` command so positional shard file args apply to vitest',
    )
    const vitestConfig = readFileSync(path.join(repoRoot, 'apps/server/vitest.config.ts'), 'utf8')
    assert.match(vitestConfig, /include:\s*\['src\/\*\*\/\*\.test\.ts'\]/)
    assert.match(vitestConfig, /exclude:\s*\['dist\/\*\*',\s*'node_modules\/\*\*'\]/)
  })

  it('keeps Tests workers read-only on Typecheck exact full node_modules cache key and runner parity', () => {
    const workflow = readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8')

    function jobBlock(jobId) {
      const jobMatch = new RegExp(`^  ${jobId}:\\n([\\s\\S]*?)(?=^  [a-z0-9_-]+:|$(?![\\r\\n]))`, 'm').exec(workflow)
      assert.ok(jobMatch, `expected job ${jobId} in .github/workflows/ci.yml`)
      return jobMatch[1]
    }

    function jobRunner(jobId) {
      const match = /^\s+runs-on:\s*(.+?)\s*$/m.exec(jobBlock(jobId))
      assert.ok(match, `expected runs-on in job ${jobId}`)
      return match[1]
    }

    function setupNodeInputs(jobId) {
      const stepMatch = /uses:\s*\.\/\.github\/actions\/setup-node\n(?:\s+with:\n((?:\s{10,}[^\n]+\n)+))?/.exec(jobBlock(jobId))
      assert.ok(stepMatch, `expected setup-node step in job ${jobId}`)
      const inputs = {}
      for (const line of (stepMatch[1] ?? '').split('\n')) {
        const kv = /^\s+([a-z0-9_-]+):\s*(.+?)\s*$/.exec(line)
        if (kv) inputs[kv[1]] = kv[2].replace(/^'|'$/g, '')
      }
      return inputs
    }

    const typecheckInputs = setupNodeInputs('typecheck')
    const typecheckRunner = jobRunner('typecheck')
    assert.equal(typecheckInputs['cache-node-modules'], 'true')
    assert.equal(typecheckInputs['cache-scope'], 'all')
    assert.equal(typecheckInputs['skip-electron-download'], 'true')
    assert.equal(
      typecheckInputs['save-cache'],
      '${{ github.event_name == \'push\' }}',
      'typecheck must be the single push-only writer for cache-scope: all',
    )

    const { 'save-cache': _typecheckSave, ...expectedAllKeyInputs } = typecheckInputs
    for (const jobId of ['build', 'test-server', 'test-web', 'test-client']) {
      const inputs = setupNodeInputs(jobId)
      assert.equal(jobRunner(jobId), typecheckRunner, `${jobId} must share runner OS/arch with typecheck`)
      assert.equal(inputs['save-cache'], 'false', `${jobId} must be read-only (save-cache: 'false')`)
      const { 'save-cache': _workerSave, ...workerKeyInputs } = inputs
      assert.deepEqual(
        workerKeyInputs,
        expectedAllKeyInputs,
        `${jobId} setup-node inputs must match typecheck exactly to share the same cache key`,
      )
    }

    // Verify root-scope cache writer parity as well (Docs push-only writer, Lint read-only).
    const docsInputs = setupNodeInputs('docs')
    const lintInputs = setupNodeInputs('lint')
    assert.equal(jobRunner('lint'), jobRunner('docs'))
    assert.equal(docsInputs['cache-scope'], 'root')
    assert.equal(docsInputs['save-cache'], '${{ github.event_name == \'push\' }}')
    assert.equal(lintInputs['save-cache'], 'false')
    const { 'save-cache': _docsSave, ...expectedRootKeyInputs } = docsInputs
    const { 'save-cache': _lintSave, ...lintKeyInputs } = lintInputs
    assert.deepEqual(lintKeyInputs, expectedRootKeyInputs)
  })
})
