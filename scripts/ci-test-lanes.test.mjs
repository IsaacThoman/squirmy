import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildWebShardCommands,
  discoverServerTestFiles,
  LANES,
  parseShardArg,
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

  it('validates shard specifications and CLI shard args', () => {
    assert.deepEqual(parseShardSpec('1/2'), { index: 1, total: 2 })
    assert.deepEqual(parseShardSpec('2/2'), { index: 2, total: 2 })
    assert.deepEqual(parseShardSpec('3/3'), { index: 3, total: 3 })
    assert.throws(() => parseShardSpec('0/2'))
    assert.throws(() => parseShardSpec('3/2'))
    assert.throws(() => parseShardSpec('4/3'))
    assert.throws(() => parseShardSpec('bad'))

    assert.equal(parseShardArg([], { required: false }), null)
    assert.throws(() => parseShardArg([], { required: true }), /Missing required --shard/)
    assert.deepEqual(parseShardArg(['--shard', '2/3'], { required: true }), { index: 2, total: 3 })
    assert.deepEqual(parseShardArg(['--shard=1/2'], { required: false }), { index: 1, total: 2 })
    assert.throws(() => parseShardArg(['--shard'], { required: false }), /Unexpected arguments/)
    assert.throws(() => parseShardArg(['--shard', '1/2', 'extra'], { required: false }), /Unexpected arguments/)
    assert.throws(() => parseShardArg(['--unknown'], { required: false }), /Unexpected arguments/)
  })

  it('builds web shard commands with native Vitest --shard and test:zones once on the final shard', () => {
    assert.deepEqual(buildWebShardCommands(1, 2), [
      ['exec', '--no', '-w', '@squirmy/web', '--', 'vitest', 'run', '--shard=1/2'],
    ])
    assert.deepEqual(buildWebShardCommands(2, 2), [
      ['exec', '--no', '-w', '@squirmy/web', '--', 'vitest', 'run', '--shard=2/2'],
      ['run', 'test:zones', '-w', '@squirmy/web'],
    ])
    assert.throws(
      () => buildWebShardCommands(1, 2, { workspaces: ['@squirmy/web', '@squirmy/other'] }),
      /requires exactly one workspace/,
    )
  })

  it('guards against apps/server and apps/web test script or vitest config drift', () => {
    const serverManifest = JSON.parse(readFileSync(path.join(repoRoot, 'apps/server/package.json'), 'utf8'))
    assert.equal(
      serverManifest.scripts?.test,
      'vitest run',
      'apps/server scripts.test must remain a single `vitest run` command so positional shard file args apply to vitest',
    )
    const vitestConfig = readFileSync(path.join(repoRoot, 'apps/server/vitest.config.ts'), 'utf8')
    assert.match(vitestConfig, /include:\s*\['src\/\*\*\/\*\.test\.ts'\]/)
    assert.match(vitestConfig, /exclude:\s*\['dist\/\*\*',\s*'node_modules\/\*\*'\]/)

    const webManifest = JSON.parse(readFileSync(path.join(repoRoot, 'apps/web/package.json'), 'utf8'))
    assert.equal(
      webManifest.scripts?.test,
      'vitest run && npm run test:zones',
      'apps/web scripts.test must remain `vitest run && npm run test:zones` so sharded CI stays an exact decomposition of local npm test',
    )
    assert.match(webManifest.scripts?.['test:zones'] ?? '', /TZ=America\/Los_Angeles\s+vitest run src\/lib\/lib\.test\.ts/)
    assert.match(webManifest.scripts?.['test:zones'] ?? '', /TZ=Pacific\/Auckland\s+vitest run src\/lib\/lib\.test\.ts/)
    assert.equal(LANES.web.zoneScriptOnLastShard, 'test:zones')
    assert.deepEqual(LANES.web.workspaces, ['@squirmy/web'])
  })

  it('verifies native Vitest --shard executes a complete, disjoint union across multi-project suites', () => {
    const webRequire = createRequire(path.join(repoRoot, 'apps/web/package.json'))
    const vitestPkgPath = webRequire.resolve('vitest/package.json')
    const vitestPkg = JSON.parse(readFileSync(vitestPkgPath, 'utf8'))
    const vitestBin = typeof vitestPkg.bin === 'string' ? vitestPkg.bin : vitestPkg.bin?.vitest
    assert.ok(vitestBin, 'expected vitest bin entry in vitest/package.json')
    const vitestEntry = path.resolve(path.dirname(vitestPkgPath), vitestBin)
    const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-vitest-shard-'))
    try {
      writeFileSync(path.join(dir, 'vitest.config.mjs'), [
        'export default {',
        '  test: {',
        '    projects: [',
        "      { test: { name: 'alpha', include: ['a.test.mjs', 'b.test.mjs', 'c.test.mjs'] } },",
        "      { test: { name: 'beta', include: ['a.test.mjs', 'd.test.mjs'] } },",
        '    ],',
        '  },',
        '}',
      ].join('\n'))
      for (const name of ['a', 'b', 'c', 'd']) {
        writeFileSync(
          path.join(dir, `${name}.test.mjs`),
          `import { expect, test } from 'vitest'\ntest('${name}', () => { expect('${name}').toBe('${name}') })\n`,
        )
      }

      const runShard = (shard) => {
        const outFile = path.join(dir, `out-${shard.replace('/', '-')}.json`)
        const res = spawnSync(
          process.execPath,
          [vitestEntry, 'run', '--shard', shard, '--reporter=json', `--outputFile=${outFile}`],
          { cwd: dir, encoding: 'utf8' },
        )
        assert.equal(res.status, 0, `vitest --shard ${shard} failed:\n${res.stdout}\n${res.stderr}`)
        const report = JSON.parse(readFileSync(outFile, 'utf8'))
        const executed = []
        for (const suite of report.testResults) {
          const rel = path.basename(suite.name)
          for (const tr of suite.assertionResults) {
            executed.push(`${rel}::${tr.fullName}`)
          }
        }
        return { numPassedTests: report.numPassedTests, executed }
      }

      const s1 = runShard('1/2')
      const s2 = runShard('2/2')
      assert.ok(s1.numPassedTests > 0 && s2.numPassedTests > 0, 'both shards must execute tests')
      // alpha runs a,b,c (3) and beta runs a,d (2) -> 5 total project-file executions across 2 shards.
      assert.equal(s1.numPassedTests + s2.numPassedTests, 5)
      const all = [...s1.executed, ...s2.executed].sort()
      assert.deepEqual(all, ['a.test.mjs::a', 'a.test.mjs::a', 'b.test.mjs::b', 'c.test.mjs::c', 'd.test.mjs::d'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('guards CI workflow matrix shard counts, args, failure policy, aggregate Tests gate, and release gate', () => {
    const workflow = readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8')

    function jobBlock(jobId) {
      const jobMatch = new RegExp(`^  ${jobId}:\\n([\\s\\S]*?)(?=^  [a-z0-9_-]+:|$(?![\\r\\n]))`, 'm').exec(workflow)
      assert.ok(jobMatch, `expected job ${jobId} in .github/workflows/ci.yml`)
      return jobMatch[1]
    }

    function assertMatrixLane(jobId, laneName, expectedLabelPrefix, expectedTotal) {
      const block = jobBlock(jobId)
      assert.match(block, /fail-fast:\s*false/, `${jobId} must keep fail-fast: false`)
      const matrixMatch = /matrix:\n\s+shard:\s*\[([^\]]+)\]/.exec(block)
      assert.ok(matrixMatch, `${jobId} must define matrix.shard`)
      const shards = matrixMatch[1].split(',').map(v => Number(v.trim()))
      const expectedShards = Array.from({ length: expectedTotal }, (_, i) => i + 1)
      assert.deepEqual(shards, expectedShards, `${jobId} matrix.shard must be ${JSON.stringify(expectedShards)}`)
      assert.match(
        block,
        new RegExp(`name: ${expectedLabelPrefix} \\$\\{\\{ matrix\\.shard \\}\\}/${expectedTotal}\\)`),
        `${jobId} name must match shard total /${expectedTotal}`,
      )
      assert.match(
        block,
        new RegExp(`node scripts/ci-test-lanes\\.mjs ${laneName} --shard \\$\\{\\{ matrix\\.shard \\}\\}/${expectedTotal}`),
        `${jobId} CLI --shard arg must match matrix total /${expectedTotal}`,
      )
    }

    assertMatrixLane('test-server', 'server', 'Tests \\(server', 3)
    assertMatrixLane('test-web', 'web', 'Tests \\(web', 2)

    // Audio tools cache remains single-writer on push shard 1.
    assert.match(
      jobBlock('test-server'),
      /if: github\.event_name == 'push' && matrix\.shard == 1 && steps\.audio_tools_cache\.outputs\.cache-hit != 'true'/,
    )

    // Aggregate Tests gate preserves check identity, always() fail-closed policy, and exact lane checks.
    // Supports both unrouted (3-lane) and #1014-routed (changes + 3-lane) gate forms.
    const testGate = jobBlock('test')
    assert.match(testGate, /^\s+name: Tests$/m)
    assert.match(testGate, /^\s+if: \$\{\{ always\(\) \}\}$/m)
    const needsMatch = /^\s+needs:\n((?:\s+-\s+[a-z0-9_-]+\n)+)/m.exec(testGate)
    assert.ok(needsMatch, 'Tests gate must declare needs')
    const gateNeeds = [...needsMatch[1].matchAll(/^\s+-\s+([a-z0-9_-]+)$/gm)].map(m => m[1])
    const hasChangesGate = gateNeeds.includes('changes')
    assert.deepEqual(
      gateNeeds.filter(name => name !== 'changes'),
      ['test-server', 'test-web', 'test-client'],
    )

    if (!hasChangesGate) {
      const jqExprMatch = /jq -e '([^']+)'/.exec(testGate)
      assert.ok(jqExprMatch, 'Tests gate must validate needs via jq -e')
      const jqExpr = jqExprMatch[1]

      const evalGate = (needsObj) => spawnSync('jq', ['-e', jqExpr], {
        input: JSON.stringify(needsObj),
        encoding: 'utf8',
      }).status

      assert.equal(evalGate({
        'test-server': { result: 'success' },
        'test-web': { result: 'success' },
        'test-client': { result: 'success' },
      }), 0)
      for (const badResult of ['failure', 'cancelled', 'skipped']) {
        assert.notEqual(evalGate({
          'test-server': { result: 'success' },
          'test-web': { result: badResult },
          'test-client': { result: 'success' },
        }), 0, `Tests gate must fail closed when test-web is ${badResult}`)
      }
      assert.notEqual(evalGate({
        'test-server': { result: 'success' },
        'test-web': { result: 'success' },
      }), 0, 'Tests gate must fail closed if a lane is missing')
    } else {
      assert.match(testGate, /jq -e --arg routing/)
      assert.match(testGate, /"test-server"/)
      assert.match(testGate, /"test-web"/)
      assert.match(testGate, /"test-client"/)
    }

    // Release gate stays main-push only and depends on the full CI check set.
    const releaseJob = jobBlock('release')
    assert.match(releaseJob, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/)
    assert.match(releaseJob, /needs:\n\s+- lint\n\s+- typecheck\n\s+- build\n\s+- docs\n\s+- test\n\s+- image/)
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
