// Runs workspace build or typecheck scripts in parallel across the internal
// workspace dependency DAG without duplicate compiles.
//
//   node scripts/run-workspaces.mjs build
//   node scripts/run-workspaces.mjs typecheck
//   node scripts/run-workspaces.mjs typecheck --dry-run
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts'])
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'out', '.vite', 'ios', 'android', 'coverage'])

/** Expands simple `dir/*` workspace patterns from the root package.json. */
export function discoverWorkspaces(rootDir) {
  const rootManifest = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  const patterns = Array.isArray(rootManifest.workspaces) ? rootManifest.workspaces : []

  const workspaceDirs = []
  for (const pattern of patterns) {
    if (pattern.endsWith('/*')) {
      const parent = path.join(rootDir, pattern.slice(0, -2))
      if (!existsSync(parent)) continue
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = path.join(parent, entry.name)
        if (existsSync(path.join(dir, 'package.json'))) workspaceDirs.push(dir)
      }
    } else {
      const dir = path.join(rootDir, pattern)
      if (existsSync(path.join(dir, 'package.json'))) workspaceDirs.push(dir)
    }
  }

  const workspaces = new Map()
  for (const dir of workspaceDirs.sort()) {
    const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    if (!manifest.name) continue
    workspaces.set(manifest.name, {
      name: manifest.name,
      dir,
      relDir: path.relative(rootDir, dir).split(path.sep).join('/'),
      scripts: manifest.scripts ?? {},
      rawDeps: {
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.peerDependencies,
      },
      deps: new Set(),
      sourceCount: countSourceFiles(dir),
    })
  }

  for (const ws of workspaces.values()) {
    for (const depName of Object.keys(ws.rawDeps)) {
      if (depName !== ws.name && workspaces.has(depName)) {
        ws.deps.add(depName)
      }
    }
  }

  // Some workspaces (such as apps/desktop -> ../web/src/*) reference another
  // workspace's source via tsconfig path aliases rather than a package.json dep.
  // Inherit that target workspace's internal dependencies so prerequisites build first.
  const dirToWorkspace = new Map([...workspaces.values()].map(ws => [path.resolve(ws.dir), ws]))
  for (const ws of workspaces.values()) {
    const tsconfigPath = path.join(ws.dir, 'tsconfig.json')
    if (!existsSync(tsconfigPath)) continue
    let tsconfig
    try {
      tsconfig = parseJsonc(readFileSync(tsconfigPath, 'utf8'))
    } catch {
      continue
    }
    const pathsMap = tsconfig?.compilerOptions?.paths
    if (!pathsMap || typeof pathsMap !== 'object') continue
    for (const targets of Object.values(pathsMap)) {
      if (!Array.isArray(targets)) continue
      for (const target of targets) {
        if (typeof target !== 'string') continue
        const resolved = path.resolve(ws.dir, target.replace(/\*.*$/, ''))
        for (const [otherDir, otherWs] of dirToWorkspace) {
          if (otherWs.name === ws.name) continue
          if (resolved === otherDir || resolved.startsWith(`${otherDir}${path.sep}`)) {
            for (const dep of otherWs.deps) ws.deps.add(dep)
          }
        }
      }
    }
  }

  return workspaces
}

function countSourceFiles(dir) {
  let count = 0
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) stack.push(path.join(current, entry.name))
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        count += 1
      }
    }
  }
  return count
}

/**
 * Builds the task DAG for `build` or `typecheck`.
 * - `build`: builds every workspace that defines a `build` script exactly once.
 * - `typecheck`: builds every workspace that another workspace depends on (plus
 *   any transitive build dependencies) and runs `typecheck` on every workspace
 *   that defines a `typecheck` script.
 */
export function buildTaskGraph(workspaces, mode) {
  if (mode !== 'build' && mode !== 'typecheck') {
    throw new Error(`Unsupported mode "${mode}". Expected "build" or "typecheck".`)
  }

  const tasks = new Map()

  const ensureBuildTask = name => {
    const id = `build:${name}`
    if (tasks.has(id)) return id
    const ws = workspaces.get(name)
    if (!ws || !ws.scripts.build) return null
    const task = {
      id,
      kind: 'build',
      workspace: name,
      relDir: ws.relDir,
      script: 'build',
      deps: new Set(),
      weight: ws.sourceCount,
    }
    tasks.set(id, task)
    for (const depName of ws.deps) {
      const depId = ensureBuildTask(depName)
      if (depId) task.deps.add(depId)
    }
    return id
  }

  if (mode === 'build') {
    for (const ws of workspaces.values()) {
      if (ws.scripts.build) ensureBuildTask(ws.name)
    }
  } else {
    for (const ws of workspaces.values()) {
      if (!ws.scripts.typecheck) continue
      const id = `typecheck:${ws.name}`
      const task = {
        id,
        kind: 'typecheck',
        workspace: ws.name,
        relDir: ws.relDir,
        script: 'typecheck',
        deps: new Set(),
        weight: ws.sourceCount,
      }
      for (const depName of ws.deps) {
        const depId = ensureBuildTask(depName)
        if (depId) task.deps.add(depId)
      }
      tasks.set(id, task)
    }
  }

  // Verify the task graph is acyclic and compute transitive downstream counts
  // so prerequisite builds always outrank leaf tasks.
  const visiting = new Set()
  const visited = new Set()
  const visit = id => {
    if (visited.has(id)) return
    if (visiting.has(id)) throw new Error(`Dependency cycle detected involving ${id}`)
    visiting.add(id)
    for (const depId of tasks.get(id).deps) visit(depId)
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of tasks.keys()) visit(id)

  const dependents = new Map([...tasks.keys()].map(id => [id, new Set()]))
  for (const task of tasks.values()) {
    for (const depId of task.deps) dependents.get(depId).add(task.id)
  }

  const downstreamMemo = new Map()
  const countDownstream = id => {
    if (downstreamMemo.has(id)) return downstreamMemo.get(id)
    const seen = new Set()
    const stack = [...dependents.get(id)]
    while (stack.length > 0) {
      const next = stack.pop()
      if (seen.has(next)) continue
      seen.add(next)
      for (const child of dependents.get(next)) stack.push(child)
    }
    downstreamMemo.set(id, seen.size)
    return seen.size
  }

  for (const task of tasks.values()) {
    task.downstreamCount = countDownstream(task.id)
  }

  return tasks
}

/**
 * Returns the exact `build` task subgraph for `workspaceNames`, failing closed if
 * any requested workspace is missing, lacks a `build` script, is duplicated, or
 * depends on a buildable workspace outside `workspaceNames`.
 */
export function buildSubsetTaskGraph(workspaces, workspaceNames) {
  const full = buildTaskGraph(workspaces, 'build')
  const selectedIds = new Set()
  for (const name of workspaceNames) {
    const id = `build:${name}`
    if (selectedIds.has(id)) throw new Error(`Duplicate workspace "${name}" in build subset.`)
    if (!full.has(id)) throw new Error(`Workspace "${name}" is missing or has no build script.`)
    selectedIds.add(id)
  }
  if (selectedIds.size === 0) throw new Error('Build subset must not be empty.')

  const tasks = new Map()
  for (const id of selectedIds) {
    const task = full.get(id)
    for (const depId of task.deps) {
      if (!selectedIds.has(depId)) {
        throw new Error(
          `Workspace "${task.workspace}" depends on "${depId.slice('build:'.length)}", which is missing from the build subset.`,
        )
      }
    }
    tasks.set(id, { ...task, deps: new Set(task.deps) })
  }
  return tasks
}

/** Parses JSON with optional `//` or `/* *\/` comments and trailing commas (tsconfig JSONC). */
export function parseJsonc(text) {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
      if (i < text.length) out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i += 1
      continue
    }
    out += ch
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

/**
 * Resolves how to invoke npm across platforms. When invoked under npm, spawning
 * Node directly with `npm_execpath` avoids Windows `spawn('npm.cmd')` EINVAL
 * rejections under Node 22/24 without opening a shell.
 */
export function resolveNpmInvocation(
  task,
  { env = process.env, platform = process.platform, execPath = process.execPath } = {},
) {
  const npmArgs = ['run', task.script, '-w', task.workspace]
  if (env.npm_execpath) {
    return { command: execPath, args: [env.npm_execpath, ...npmArgs], shell: false }
  }
  if (platform === 'win32') {
    return { command: 'npm.cmd', args: npmArgs, shell: true }
  }
  return { command: 'npm', args: npmArgs, shell: false }
}

function defaultExecutor(task, rootDir) {
  return new Promise(resolve => {
    const started = performance.now()
    const { command, args, shell } = resolveNpmInvocation(task)
    const child = spawn(command, args, {
      cwd: rootDir,
      env: process.env,
      shell,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const chunks = []
    child.stdout.on('data', chunk => chunks.push(chunk))
    child.stderr.on('data', chunk => chunks.push(chunk))
    child.on('error', error => {
      resolve({
        code: 1,
        durationMs: performance.now() - started,
        output: `${Buffer.concat(chunks).toString('utf8')}\n${error.message}\n`,
      })
    })
    child.on('close', (code, signal) => {
      const suffix = signal ? `\nTerminated by signal ${signal}\n` : ''
      resolve({
        code: code ?? 1,
        durationMs: performance.now() - started,
        output: Buffer.concat(chunks).toString('utf8') + suffix,
      })
    })
  })
}

/**
 * Executes all tasks in `tasks` respecting dependencies with up to `concurrency`
 * parallel workers. Ready tasks are prioritized by downstream fan-out first,
 * then by descending source file count (longest-job-first).
 */
export async function runTaskGraph(tasks, { concurrency, rootDir, executor = defaultExecutor, logger = console } = {}) {
  const limit = Math.max(1, Number(concurrency) || os.availableParallelism())
  const remaining = new Map(tasks)
  const completed = new Set()
  const failed = new Set()
  const skipped = new Set()
  const running = new Set()
  const results = []

  const priorityCompare = (a, b) => {
    if (b.downstreamCount !== a.downstreamCount) return b.downstreamCount - a.downstreamCount
    if (b.weight !== a.weight) return b.weight - a.weight
    return a.id.localeCompare(b.id)
  }

  return new Promise(resolve => {
    const schedule = () => {
      // Skip any task whose prerequisite failed or was skipped.
      let changed = true
      while (changed) {
        changed = false
        for (const [id, task] of remaining) {
          if (running.has(id)) continue
          const blocked = [...task.deps].some(depId => failed.has(depId) || skipped.has(depId))
          if (blocked) {
            remaining.delete(id)
            skipped.add(id)
            results.push({ id, status: 'skipped', code: 0, durationMs: 0 })
            changed = true
          }
        }
      }

      if (remaining.size === 0 && running.size === 0) {
        resolve({ ok: failed.size === 0, completed, failed, skipped, results })
        return
      }

      const ready = []
      for (const task of remaining.values()) {
        if (running.has(task.id)) continue
        const depsDone = [...task.deps].every(depId => completed.has(depId))
        if (depsDone) ready.push(task)
      }
      ready.sort(priorityCompare)

      while (running.size < limit && ready.length > 0) {
        const task = ready.shift()
        running.add(task.id)
        executor(task, rootDir).then(outcome => {
          running.delete(task.id)
          remaining.delete(task.id)
          const secs = (outcome.durationMs / 1000).toFixed(1)
          if (outcome.code === 0) {
            completed.add(task.id)
            results.push({ id: task.id, status: 'ok', code: 0, durationMs: outcome.durationMs })
            logger.log(`[ok] ${task.script} ${task.workspace} (${secs}s)`)
          } else {
            failed.add(task.id)
            results.push({ id: task.id, status: 'failed', code: outcome.code, durationMs: outcome.durationMs })
            logger.error(`[fail] ${task.script} ${task.workspace} (exit ${outcome.code}, ${secs}s)`)
            if (outcome.output?.trim()) logger.error(outcome.output.trimEnd())
          }
          schedule()
        })
      }
    }

    schedule()
  })
}

async function main() {
  const args = process.argv.slice(2)
  const mode = args.find(arg => !arg.startsWith('-'))
  const dryRun = args.includes('--dry-run')
  const concurrencyFlag = args.find(arg => arg.startsWith('--concurrency='))
  const envConcurrency = process.env.SQUIRMY_CONCURRENCY
  const concurrency = concurrencyFlag
    ? Number(concurrencyFlag.slice('--concurrency='.length))
    : envConcurrency
      ? Number(envConcurrency)
      : os.availableParallelism()

  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const workspaces = discoverWorkspaces(rootDir)
  const tasks = buildTaskGraph(workspaces, mode)

  if (dryRun) {
    const summary = [...tasks.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(task => ({
        id: task.id,
        workspace: task.workspace,
        script: task.script,
        deps: [...task.deps].sort(),
        downstreamCount: task.downstreamCount,
        weight: task.weight,
      }))
    console.log(JSON.stringify({ mode, concurrency: Math.max(1, Number(concurrency) || 1), tasks: summary }, null, 2))
    return
  }

  const started = performance.now()
  console.log(`Running ${tasks.size} workspace ${mode} tasks (concurrency=${Math.max(1, Number(concurrency) || 1)})`)
  const summary = await runTaskGraph(tasks, { concurrency, rootDir })
  const elapsed = ((performance.now() - started) / 1000).toFixed(1)
  if (!summary.ok) {
    console.error(
      `${mode} failed in ${elapsed}s (${summary.failed.size} failed, ${summary.skipped.size} skipped, ${summary.completed.size} passed).`,
    )
    process.exit(1)
  }
  console.log(`${mode} finished ${summary.completed.size} tasks in ${elapsed}s.`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
