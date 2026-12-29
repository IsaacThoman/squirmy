import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildTaskGraph, discoverWorkspaces, parseJsonc, resolveNpmInvocation, runTaskGraph } from './run-workspaces.mjs'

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
