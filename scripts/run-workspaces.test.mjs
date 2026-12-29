import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSubsetTaskGraph, buildTaskGraph, discoverWorkspaces, parseJsonc, resolveNpmInvocation, runTaskGraph } from './run-workspaces.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('build graph covers every buildable workspace exactly once with no duplicates', () => {
  const workspaces = discoverWorkspaces(rootDir)
  const tasks = buildTaskGraph(workspaces, 'build')

  const buildable = [...workspaces.values()].filter(ws => Boolean(ws.scripts.build)).map(ws => ws.name).sort()
  const planned = [...tasks.values()].map(task => task.workspace).sort()

  assert.deepEqual(planned, buildable)
  assert.equal(tasks.size, buildable.length)

  // Key dependency edges: packages -> adapters/speaker -> apps, including desktop's tsconfig alias to web.
  assert.ok(tasks.get('build:@squirmy/client-core').deps.has('build:@squirmy/contracts'))
  assert.ok(tasks.get('build:@squirmy/adapter-mock').deps.has('build:@squirmy/provider-kit'))
  assert.ok(tasks.get('build:@squirmy/server').deps.has('build:@squirmy/speaker'))
  assert.ok(tasks.get('build:@squirmy/server').deps.has('build:@squirmy/adapter-cold-storage'))
  assert.ok(tasks.get('build:@squirmy/web').deps.has('build:@squirmy/adapter-mock'))
  assert.ok(tasks.get('build:@squirmy/desktop').deps.has('build:@squirmy/contracts'))
  assert.ok(tasks.get('build:@squirmy/desktop').deps.has('build:@squirmy/client-core'))
  assert.ok(tasks.get('build:@squirmy/desktop').deps.has('build:@squirmy/adapter-mock'))
})

test('typecheck graph builds all prerequisites and typechecks every workspace', () => {
  const workspaces = discoverWorkspaces(rootDir)
  const tasks = buildTaskGraph(workspaces, 'typecheck')

  const typecheckable = [...workspaces.values()]
    .filter(ws => Boolean(ws.scripts.typecheck))
    .map(ws => ws.name)
    .sort()
  const typecheckTasks = [...tasks.values()]
    .filter(task => task.kind === 'typecheck')
    .map(task => task.workspace)
    .sort()
  const buildTasks = [...tasks.values()]
    .filter(task => task.kind === 'build')
    .map(task => task.workspace)
    .sort()

  assert.deepEqual(typecheckTasks, typecheckable)
  assert.deepEqual(buildTasks, [
    '@squirmy/adapter-cold-storage',
    '@squirmy/adapter-mock',
    '@squirmy/client-core',
    '@squirmy/contracts',
    '@squirmy/provider-kit',
    '@squirmy/speaker',
  ])
  assert.ok(tasks.get('typecheck:@squirmy/mobile').deps.has('build:@squirmy/client-core'))
  assert.ok(tasks.get('typecheck:@squirmy/desktop').deps.has('build:@squirmy/client-core'))
  assert.ok(tasks.get('typecheck:@squirmy/server').deps.has('build:@squirmy/speaker'))
})

test('runTaskGraph respects dependency ordering and concurrency cap', async () => {
  const workspaces = discoverWorkspaces(rootDir)
  const tasks = buildTaskGraph(workspaces, 'build')
  const finished = new Set()
  let active = 0
  let peak = 0
  const quiet = { log() {}, error() {} }

  const summary = await runTaskGraph(tasks, {
    concurrency: 3,
    rootDir,
    logger: quiet,
    executor: async task => {
      for (const depId of task.deps) {
        assert.ok(finished.has(depId), `${task.id} ran before dependency ${depId} finished`)
      }
      active += 1
      peak = Math.max(peak, active)
      await new Promise(r => setTimeout(r, 5))
      active -= 1
      finished.add(task.id)
      return { code: 0, durationMs: 5, output: '' }
    },
  })

  assert.equal(summary.ok, true)
  assert.equal(summary.completed.size, tasks.size)
  assert.ok(peak <= 3, `peak concurrency ${peak} exceeded 3`)
  assert.ok(peak >= 2, `expected parallel execution, peak concurrency was ${peak}`)
})

test('runTaskGraph propagates failures and skips blocked downstream tasks', async () => {
  const workspaces = discoverWorkspaces(rootDir)
  const tasks = buildTaskGraph(workspaces, 'build')
  const quiet = { log() {}, error() {} }

  const summary = await runTaskGraph(tasks, {
    concurrency: 4,
    rootDir,
    logger: quiet,
    executor: async task => {
      await new Promise(r => setTimeout(r, 2))
      if (task.id === 'build:@squirmy/provider-kit') {
        return { code: 2, durationMs: 2, output: 'type error in provider-kit' }
      }
      return { code: 0, durationMs: 2, output: '' }
    },
  })

  assert.equal(summary.ok, false)
  assert.ok(summary.failed.has('build:@squirmy/provider-kit'))
  assert.ok(summary.skipped.has('build:@squirmy/adapter-mock'))
  assert.ok(summary.skipped.has('build:@squirmy/adapter-cold-storage'))
  assert.ok(summary.skipped.has('build:@squirmy/server'))
  assert.ok(summary.completed.has('build:@squirmy/contracts'))
  assert.ok(summary.completed.has('build:@squirmy/client-core'))
  assert.ok(summary.completed.has('build:@squirmy/speaker'))
})

test('resolveNpmInvocation uses npm_execpath directly on Windows and POSIX', () => {
  const task = { script: 'typecheck', workspace: '@squirmy/server' }

  const viaNpmWin = resolveNpmInvocation(task, {
    env: { npm_execpath: 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js' },
    platform: 'win32',
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
  })
  assert.deepEqual(viaNpmWin, {
    command: 'C:\\Program Files\\nodejs\\node.exe',
    args: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'run', 'typecheck', '-w', '@squirmy/server'],
    shell: false,
  })

  const fallbackWin = resolveNpmInvocation(task, { env: {}, platform: 'win32' })
  assert.deepEqual(fallbackWin, {
    command: 'npm.cmd',
    args: ['run', 'typecheck', '-w', '@squirmy/server'],
    shell: true,
  })

  const fallbackPosix = resolveNpmInvocation(task, { env: {}, platform: 'linux' })
  assert.deepEqual(fallbackPosix, {
    command: 'npm',
    args: ['run', 'typecheck', '-w', '@squirmy/server'],
    shell: false,
  })
})

function extractWorkflowJob(workflow, jobId) {
  const normalized = workflow.replace(/\r\n/g, '\n')
  const jobsStart = normalized.indexOf('\njobs:\n')
  assert.notEqual(jobsStart, -1, 'expected top-level jobs section in .github/workflows/ci.yml')
  const jobsSection = `${normalized.slice(jobsStart)}\n  __eof__:`
  const match = jobsSection.match(new RegExp(`^  ${jobId}:\\n([\\s\\S]*?)(?=\\n  [a-zA-Z0-9_-]+:)`, 'm'))
  assert.ok(match, `expected job "${jobId}" in .github/workflows/ci.yml`)
  return match[1]
}

test('root package.json scripts and hooks stay in parity with workspace runner graphs', () => {
  const rootManifest = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  const scripts = rootManifest.scripts ?? {}

  assert.equal(
    scripts['build:packages'],
    'npm run build -w @squirmy/contracts && npm run build -w @squirmy/client-core',
  )
  assert.equal(
    scripts['build:adapters'],
    'npm run build -w @squirmy/provider-kit && npm run build -w @squirmy/adapter-mock && npm run build -w @squirmy/adapter-cold-storage',
  )
  assert.equal(scripts['build:speaker'], 'npm run build -w @squirmy/speaker')
  assert.equal(
    scripts.build,
    'npm run build:packages && npm run build:adapters && npm run build:speaker && npm run build --workspaces --if-present',
  )
  assert.equal(
    scripts.typecheck,
    'npm run build:packages && npm run build:adapters && npm run build:speaker && npm run typecheck --workspaces --if-present',
  )

  for (const name of ['build', 'typecheck', 'build:packages', 'build:adapters', 'build:speaker']) {
    assert.equal(scripts[`pre${name}`], undefined, `root package.json must not add pre${name} skipped by CI runner`)
    assert.equal(scripts[`post${name}`], undefined, `root package.json must not add post${name} skipped by CI runner`)
  }

  const rootPrereqs = ['build:packages', 'build:adapters', 'build:speaker']
    .flatMap(name => [...scripts[name].matchAll(/npm run build -w (\S+)/g)].map(match => match[1]))
    .sort()

  const workspaces = discoverWorkspaces(rootDir)
  const buildTasks = buildTaskGraph(workspaces, 'build')
  const typecheckTasks = buildTaskGraph(workspaces, 'typecheck')

  const typecheckBuildTargets = [...typecheckTasks.values()]
    .filter(task => task.kind === 'build')
    .map(task => task.workspace)
    .sort()
  const typecheckTargets = [...typecheckTasks.values()]
    .filter(task => task.kind === 'typecheck')
    .map(task => task.workspace)
    .sort()
  const buildTargets = [...buildTasks.values()].map(task => task.workspace).sort()

  assert.deepEqual(typecheckBuildTargets, rootPrereqs)
  for (const prereq of rootPrereqs) {
    assert.ok(buildTasks.has(`build:${prereq}`), `build graph must include prerequisite ${prereq}`)
  }
  assert.deepEqual(
    buildTargets,
    [...workspaces.values()].filter(ws => Boolean(ws.scripts.build)).map(ws => ws.name).sort(),
  )
  assert.deepEqual(
    typecheckTargets,
    [...workspaces.values()].filter(ws => Boolean(ws.scripts.typecheck)).map(ws => ws.name).sort(),
  )
})

test('CI workflow invokes workspace runner directly in typecheck and build jobs', () => {
  const workflow = readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf8')
  const typecheckJob = extractWorkflowJob(workflow, 'typecheck')
  const buildJob = extractWorkflowJob(workflow, 'build')

  assert.match(typecheckJob, /^\s+run:\s+node scripts\/run-workspaces\.mjs typecheck$/m)
  assert.doesNotMatch(typecheckJob, /^\s+run:\s+npm run typecheck$/m)
  assert.match(typecheckJob, /^\s+run:\s+node --test scripts\/run-workspaces\.test\.mjs$/m)

  assert.match(buildJob, /^\s+run:\s+node scripts\/run-workspaces\.mjs build$/m)
  assert.doesNotMatch(buildJob, /^\s+run:\s+npm run build$/m)
})

test('parseJsonc tolerates comments, trailing commas, and URLs inside strings', () => {
  const parsed = parseJsonc(`{
    // line comment
    "url": "https://example.com/a//b/*c*/",
    /* block
       comment */
    "compilerOptions": {
      "paths": { "@/*": ["../web/src/*",], },
    },
  }`)
  assert.equal(parsed.url, 'https://example.com/a//b/*c*/')
  assert.deepEqual(parsed.compilerOptions.paths['@/*'], ['../web/src/*'])
})

test('buildSubsetTaskGraph returns exact selected build tasks and fails closed on missing deps', () => {
  const workspaces = discoverWorkspaces(rootDir)
  const prereqs = [
    '@squirmy/contracts',
    '@squirmy/client-core',
    '@squirmy/provider-kit',
    '@squirmy/adapter-mock',
    '@squirmy/adapter-cold-storage',
    '@squirmy/speaker',
  ]
  const tasks = buildSubsetTaskGraph(workspaces, prereqs)
  assert.deepEqual([...tasks.values()].map(task => task.workspace).sort(), [...prereqs].sort())
  assert.ok(tasks.get('build:@squirmy/client-core').deps.has('build:@squirmy/contracts'))
  assert.ok(tasks.get('build:@squirmy/adapter-mock').deps.has('build:@squirmy/provider-kit'))
  assert.ok(tasks.get('build:@squirmy/speaker').deps.has('build:@squirmy/client-core'))

  assert.throws(
    () => buildSubsetTaskGraph(workspaces, ['@squirmy/client-core']),
    /depends on "@squirmy\/contracts", which is missing/,
  )
  assert.throws(
    () => buildSubsetTaskGraph(workspaces, ['@squirmy/contracts', '@squirmy/adapter-mock']),
    /depends on "@squirmy\/provider-kit", which is missing/,
  )
  assert.throws(() => buildSubsetTaskGraph(workspaces, []), /must not be empty/)
  assert.throws(() => buildSubsetTaskGraph(workspaces, ['@squirmy/contracts', '@squirmy/contracts']), /Duplicate/)
  assert.throws(() => buildSubsetTaskGraph(workspaces, ['@squirmy/mobile']), /missing or has no build script/)
  assert.throws(() => buildSubsetTaskGraph(workspaces, ['@squirmy/nonexistent']), /missing or has no build script/)
})
