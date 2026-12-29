// Conservative dependency-graph change router for pull requests targeting `dev`.
// Unknown paths, manifests, lockfiles, shared configs, workflows, scripts, empty diffs,
// and diff/checkout errors always fail open (run every CI job).
// Shares workspace test-lane ownership with scripts/ci-test-lanes.mjs so adding a new
// testable workspace cannot silently bypass CI routing.
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LANES, verifyWorkspaceCoverage } from './ci-test-lanes.mjs'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const codepointSort = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

export const OUTPUT_KEYS = [
  'typecheck',
  'build',
  'docs',
  'image',
  'test_server',
  'test_web',
  'test_client',
]

export const ALL_TRUE_OUTPUTS = Object.freeze({
  typecheck: true,
  build: true,
  docs: true,
  image: true,
  test_server: true,
  test_web: true,
  test_client: true,
})

// Cross-workspace source/asset reads that are not declared in package.json dependencies.
export const EXTRA_WORKSPACE_DEPS = Object.freeze({
  // apps/desktop/tsconfig.json maps `@/*` -> `../web/src/*`, apps/desktop/src/globals.d.ts
  // imports `../../web/src/lib/desktop`, and apps/desktop/vite.renderer.config.mjs serves
  // `../web/public`. apps/desktop/vendor/appdmg-image-size/check.cjs reads
  // `apps/mobile/assets/icon.png` and forge.config.ts references `../mobile/assets/Squirmy.icon`.
  '@squirmy/desktop': ['@squirmy/web', '@squirmy/mobile'],
})

// Non-npm directories proven to be read by specific workspace builds or tests.
export const EXTRA_PATH_OWNERS = [
  // apps/web imports packages/visualizers shaders and generated MilkDrop presets directly,
  // and packages/visualizers build scripts target apps/mobile and packages/client-core.
  [/^packages\/visualizers\//, ['@squirmy/web', '@squirmy/mobile']],
  // apps/mobile/modules/watch/app.plugin.test.ts reads apps/watch/project.json, and
  // apps/mobile/modules/app-clip/app.plugin.test.ts validates apps/watch/SquirmyKit sources.
  [/^apps\/watch\//, ['@squirmy/mobile']],
  // apps/mobile/modules/app-clip/bridge.test.ts imports apps/clip/bridge/* directly, and
  // apps/mobile/modules/app-clip/app.plugin.test.ts reads apps/clip/{Remote,Views}.
  [/^apps\/clip\//, ['@squirmy/mobile']],
]

// Paths proven outside every gated CI job (Lint always runs unconditionally).
// Intentionally narrow: packaging/, site/, assets/, compose.yaml, Go modules, and all
// .github/ files are omitted here so they fail open and run full checks.
const INERT_FILES = [
  /^AGENTS\.md$/,
  /^README\.md$/,
  /^LICENSE$/,
]

// VitePress (`npm run docs:build && npm run docs:check`) reads docs/; .dockerignore excludes docs.
const DOCS_PATHS = [
  /^docs\//,
]

// Non-fail-open directories copied by `Dockerfile` (manifests, lockfile, Dockerfile,
// .dockerignore, scripts/, and apps/desktop/vendor/ already fail open via RUNS_EVERYTHING).
const DOCKER_INPUT_PATHS = [
  /^apps\/server\//,
  /^apps\/web\//,
  /^packages\//,
]

// Shared manifests, lockfiles, configs, patches, scripts, workflows, and vendored root deps
// that can affect any workspace, build, or Docker image.
const RUNS_EVERYTHING = [
  /(?:^|\/)package\.json$/,
  /(?:^|\/)package-lock\.json$/,
  /(?:^|\/)npm-shrinkwrap\.json$/,
  /^\.oxlintrc\.json$/,
  /^Dockerfile$/,
  /^\.dockerignore$/,
  /^release\.config\.mjs$/,
  /^\.gitignore$/,
  /^patches\//,
  /^scripts\//,
  /^\.github\//,
  // Referenced by root package.json (`"image-size": "file:apps/desktop/vendor/appdmg-image-size"`)
  // and copied directly by Dockerfile.
  /^apps\/desktop\/vendor\//,
  // scripts/ci-test-lanes.test.mjs (which runs inside test-client) asserts include/exclude
  // parity with apps/server/vitest.config.ts.
  /^apps\/server\/vitest\.config\.ts$/,
]

function isSafeRepoPath(file) {
  if (typeof file !== 'string' || file.length === 0) return false
  if (file.startsWith('/') || file.includes('\\') || file.includes('\0')) return false
  const segments = file.split('/')
  return !segments.some(segment => segment === '' || segment === '.' || segment === '..')
}

/**
 * Discovers all npm workspaces from root `package.json`, resolves internal workspace
 * dependencies (plus explicit cross-app reads in `extraDeps`), and verifies every
 * testable workspace is assigned to a CI test lane in `lanes`.
 */
export function readWorkspaces(repoRoot = defaultRoot, options = {}) {
  const lanes = options.lanes ?? LANES
  const extraDeps = options.extraDeps ?? EXTRA_WORKSPACE_DEPS

  verifyWorkspaceCoverage(repoRoot, lanes)

  const rootManifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  const patterns = rootManifest.workspaces ?? []
  const raw = []

  for (const pattern of patterns) {
    const manifestGlob = `${pattern.replace(/\/+$/, '')}/package.json`
    for (const relManifest of globSync(manifestGlob, { cwd: repoRoot }).sort(codepointSort)) {
      const manifest = JSON.parse(readFileSync(path.join(repoRoot, relManifest), 'utf8'))
      const dir = path.dirname(relManifest).split(path.sep).join('/')
      raw.push({
        name: manifest.name,
        dir,
        hasTest: Boolean(manifest.scripts?.test),
        allDepNames: Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        }),
      })
    }
  }

  const knownNames = new Set(raw.map(pkg => pkg.name))
  for (const [consumer, deps] of Object.entries(extraDeps)) {
    if (!knownNames.has(consumer)) {
      throw new Error(`EXTRA_WORKSPACE_DEPS references unknown workspace "${consumer}".`)
    }
    for (const dep of deps) {
      if (!knownNames.has(dep)) {
        throw new Error(`EXTRA_WORKSPACE_DEPS for "${consumer}" references unknown workspace "${dep}".`)
      }
    }
  }

  return raw.map(pkg => {
    const internalDeps = new Set(pkg.allDepNames.filter(dep => knownNames.has(dep)))
    for (const dep of extraDeps[pkg.name] ?? []) internalDeps.add(dep)
    return {
      name: pkg.name,
      dir: pkg.dir,
      hasTest: pkg.hasTest,
      deps: [...internalDeps].sort(codepointSort),
    }
  })
}

function findWorkspaceOwner(file, workspacesByDir) {
  let end = file.lastIndexOf('/')
  while (end > 0) {
    const owner = workspacesByDir.get(file.slice(0, end))
    if (owner) return owner.name
    end = file.lastIndexOf('/', end - 1)
  }
  return null
}

/**
 * Pure routing decision over changed repository-relative POSIX paths.
 * Fails open (`everything = true`) when `full` is set, `files` is null/empty,
 * or any path is unsafe, shared, or outside the proven ownership graph.
 */
export function decide(files, workspaces, options = {}) {
  const full = Boolean(options.full)
  const lanes = options.lanes ?? LANES
  const extraPathOwners = options.extraPathOwners ?? EXTRA_PATH_OWNERS

  const allNames = new Set(workspaces.map(pkg => pkg.name))
  const workspacesByDir = new Map(workspaces.map(pkg => [pkg.dir, pkg]))
  const serverLane = new Set([lanes.server?.sharded, ...(lanes.server?.extraOnLastShard ?? [])].filter(Boolean))
  const webLane = new Set(lanes.web?.workspaces ?? [])
  const clientLane = new Set(lanes.client?.workspaces ?? [])

  const failOpenReasons = []
  let everything = false
  let docs = false
  let dockerInput = false
  let affected = new Set()

  if (full) {
    everything = true
    failOpenReasons.push('full run requested')
  } else if (files === null || files === undefined) {
    everything = true
    failOpenReasons.push('changed paths unavailable')
  } else if (files.length === 0) {
    everything = true
    failOpenReasons.push('changed paths list is empty')
  } else {
    for (const file of files) {
      if (!isSafeRepoPath(file)) {
        everything = true
        failOpenReasons.push(`unsafe path: ${String(file)}`)
        continue
      }

      if (DOCKER_INPUT_PATHS.some(pattern => pattern.test(file))) {
        dockerInput = true
      }

      if (RUNS_EVERYTHING.some(pattern => pattern.test(file))) {
        everything = true
        failOpenReasons.push(`shared or config path: ${file}`)
        continue
      }

      let matched = false

      if (DOCS_PATHS.some(pattern => pattern.test(file))) {
        docs = true
        matched = true
      }

      if (INERT_FILES.some(pattern => pattern.test(file))) {
        matched = true
      }

      for (const [pattern, owners] of extraPathOwners) {
        if (pattern.test(file)) {
          matched = true
          for (const owner of owners) {
            if (!allNames.has(owner)) {
              everything = true
              failOpenReasons.push(`unknown extra owner "${owner}" for ${file}`)
            } else {
              affected.add(owner)
            }
          }
        }
      }

      const workspaceOwner = findWorkspaceOwner(file, workspacesByDir)
      if (workspaceOwner) {
        matched = true
        affected.add(workspaceOwner)
      }

      if (!matched) {
        everything = true
        failOpenReasons.push(`unrecognized path: ${file}`)
      }
    }
  }

  if (everything) {
    affected = new Set(allNames)
  } else {
    // Transitive reverse-dependency closure: if workspace B depends on A and A changed,
    // B is also affected.
    let grew = true
    while (grew) {
      grew = false
      for (const pkg of workspaces) {
        if (!affected.has(pkg.name) && pkg.deps.some(dep => affected.has(dep))) {
          affected.add(pkg.name)
          grew = true
        }
      }
    }

    // Fail open if any affected testable workspace has no assigned test lane.
    for (const pkg of workspaces) {
      if (
        affected.has(pkg.name) &&
        pkg.hasTest &&
        !serverLane.has(pkg.name) &&
        !webLane.has(pkg.name) &&
        !clientLane.has(pkg.name)
      ) {
        everything = true
        failOpenReasons.push(`unassigned testable workspace: ${pkg.name}`)
      }
    }
    if (everything) affected = new Set(allNames)
  }

  const outputs = everything
    ? { ...ALL_TRUE_OUTPUTS }
    : {
        typecheck: affected.size > 0,
        build: affected.size > 0,
        docs,
        image: dockerInput,
        test_server: [...affected].some(name => serverLane.has(name)),
        test_web: [...affected].some(name => webLane.has(name)),
        test_client: [...affected].some(name => clientLane.has(name)),
      }

  return {
    everything,
    failOpenReasons,
    affected: [...affected].sort(codepointSort),
    outputs,
  }
}

export function parseNulSeparatedPaths(content) {
  return content.split('\0').filter(Boolean)
}

function main() {
  const args = process.argv.slice(2)
  const full = args.includes('--full')
  const asJson = args.includes('--json')
  const repoRootIndex = args.indexOf('--repo-root')
  const repoRoot = repoRootIndex >= 0 ? path.resolve(args[repoRootIndex + 1]) : defaultRoot
  const pathsIndex = args.indexOf('--paths')

  let files = null
  if (pathsIndex >= 0) {
    const pathsFile = args[pathsIndex + 1]
    if (!pathsFile) throw new Error('Missing file argument after --paths.')
    // NUL-separated (`git diff --name-only --no-renames -z`): avoids C-quoting unusual paths.
    files = parseNulSeparatedPaths(readFileSync(pathsFile, 'utf8'))
  }

  const workspaces = readWorkspaces(repoRoot)
  const decision = decide(files, workspaces, { full })

  for (const reason of decision.failOpenReasons) {
    console.error(`[ci-changes] Runs everything (${reason})`)
  }
  console.error(`[ci-changes] Affected workspaces: ${decision.affected.join(', ') || 'none'}`)

  if (asJson) {
    console.log(JSON.stringify(decision, null, 2))
    return
  }

  for (const key of OUTPUT_KEYS) {
    console.log(`${key}=${decision.outputs[key]}`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
