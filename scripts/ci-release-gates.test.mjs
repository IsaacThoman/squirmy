import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ciWorkflow = readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8')
const desktopWorkflow = readFileSync(path.join(repoRoot, '.github/workflows/desktop.yml'), 'utf8')

/** Extracts the YAML body for a single top-level job under `jobs:`. */
function extractJobBlock(workflow, jobId) {
  const re = new RegExp(`^  ${jobId}:\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:|$(?!\\n))`, 'm')
  const match = re.exec(workflow)
  assert.ok(match, `Could not find job "${jobId}"`)
  return match[1]
}

function normalizeCondition(expr) {
  const collapsed = expr.replace(/\s+/g, ' ').trim()
  return collapsed.startsWith('${{') && collapsed.endsWith('}}')
    ? collapsed.slice(3, -2).trim()
    : collapsed
}

function extractJobIf(jobBlock, jobId) {
  const folded = /^    if:\s*[>|][-+]?\n((?:      .*\n?)+)/m.exec(jobBlock)
  if (folded) return normalizeCondition(folded[1])
  const inline = /^    if:\s*(.+)$/m.exec(jobBlock)
  assert.ok(inline, `Job "${jobId}" must declare an explicit if: condition`)
  return normalizeCondition(inline[1])
}

function extractJobNeeds(jobBlock, jobId) {
  const inlineList = /^    needs:\s*\[([^\]]*)\]\s*$/m.exec(jobBlock)
  if (inlineList) return inlineList[1].split(',').map(s => s.trim()).filter(Boolean)
  const inlineScalar = /^    needs:\s*([a-zA-Z0-9_-]+)\s*$/m.exec(jobBlock)
  if (inlineScalar) return [inlineScalar[1]]
  const blockList = /^    needs:\n((?:      -\s+[a-zA-Z0-9_-]+\n?)+)/m.exec(jobBlock)
  assert.ok(blockList, `Job "${jobId}" must declare needs:`)
  return [...blockList[1].matchAll(/^\s+-\s+([a-zA-Z0-9_-]+)$/gm)].map(m => m[1])
}

describe('ci.yml release and publishing gate contracts', () => {
  const MAIN_RELEASE_PREFIX =
    "!failure() && !cancelled() && github.event_name == 'push' && github.ref == 'refs/heads/main'"

  it('guards release explicitly against skipped changes while requiring all 6 direct prerequisites', () => {
    const release = extractJobBlock(ciWorkflow, 'release')
    assert.match(release, /^    name: Release$/m)
    assert.deepEqual(extractJobNeeds(release, 'release'), [
      'lint',
      'typecheck',
      'build',
      'docs',
      'test',
      'image',
    ])
    assert.equal(
      extractJobIf(release, 'release'),
      `${MAIN_RELEASE_PREFIX} && ` +
        "needs.lint.result == 'success' && " +
        "needs.typecheck.result == 'success' && " +
        "needs.build.result == 'success' && " +
        "needs.docs.result == 'success' && " +
        "needs.test.result == 'success' && " +
        "needs.image.result == 'success'",
    )
  })

  it('guards docker, desktop-release, server, and testflight explicitly with version and prerequisite checks', () => {
    const downstreamVersionGate =
      `${MAIN_RELEASE_PREFIX} && needs.release.result == 'success' && needs.release.outputs.version != ''`

    const docker = extractJobBlock(ciWorkflow, 'docker')
    assert.match(docker, /^    name: Docker$/m)
    assert.deepEqual(extractJobNeeds(docker, 'docker'), ['release', 'image'])
    assert.equal(
      extractJobIf(docker, 'docker'),
      `${MAIN_RELEASE_PREFIX} && needs.release.result == 'success' && needs.image.result == 'success' && needs.release.outputs.version != ''`,
    )

    const client = extractJobBlock(ciWorkflow, 'desktop-release')
    assert.deepEqual(extractJobNeeds(client, 'desktop-release'), ['release'])
    assert.equal(extractJobIf(client, 'desktop-release'), downstreamVersionGate)
    assert.match(client, /environment:\n\s+name: desktop-release/)

    const server = extractJobBlock(ciWorkflow, 'server')
    assert.match(server, /^    name: Server$/m)
    assert.deepEqual(extractJobNeeds(server, 'server'), ['release'])
    assert.equal(extractJobIf(server, 'server'), downstreamVersionGate)
    assert.match(server, /uses: \.\/\.github\/workflows\/desktop\.yml/)
    assert.match(server, /version: \$\{\{ needs\.release\.outputs\.version \}\}/)
    assert.match(server, /publish_release: true/)
    assert.match(server, /prebuilt_app_artifact: server-app-dist/)
    assert.match(server, /secrets: inherit/)
    assert.match(server, /permissions:\n\s+contents: write\n\s+id-token: write/)

    const testflight = extractJobBlock(ciWorkflow, 'testflight')
    assert.deepEqual(extractJobNeeds(testflight, 'testflight'), ['release'])
    assert.equal(extractJobIf(testflight, 'testflight'), downstreamVersionGate)
    assert.match(testflight, /environment: testflight/)

    assert.match(extractJobBlock(ciWorkflow, 'test-client'), /scripts\/ci-release-gates\.test\.mjs/)
  })

  it('keeps release dependencies self-contained in root devDependencies with no install scripts or workspace links', async () => {
    const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
    const lock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'))
    const releaseConfig = (await import(pathToFileURL(path.join(repoRoot, 'release.config.mjs')).href)).default

    const configuredPlugins = releaseConfig.plugins.map(entry => (Array.isArray(entry) ? entry[0] : entry))
    const requiredPackages = ['semantic-release', ...configuredPlugins]
    const rootDeps = { ...rootPkg.dependencies, ...rootPkg.devDependencies }

    for (const pkgName of requiredPackages) {
      assert.ok(pkgName in rootDeps, `Expected "${pkgName}" to be declared in root package.json`)
    }

    const resolveDep = (fromKey, depName) => {
      let dir = fromKey
      while (true) {
        const candidate = dir ? `${dir}/node_modules/${depName}` : `node_modules/${depName}`
        if (lock.packages[candidate]) return candidate
        if (!dir) break
        const idx = dir.lastIndexOf('/node_modules/')
        dir = idx >= 0 ? dir.slice(0, idx) : ''
      }
      return null
    }

    const visited = new Set()
    const missing = []
    const workspaceLinks = []
    const installScripts = []

    const walk = pkgKey => {
      if (visited.has(pkgKey)) return
      visited.add(pkgKey)
      const pkg = lock.packages[pkgKey]
      assert.ok(pkg, `Missing lockfile entry ${pkgKey}`)
      if (pkg.link) workspaceLinks.push(pkgKey)
      if (pkg.hasInstallScript) installScripts.push(pkgKey)
      const optionalDeps = pkg.optionalDependencies ?? {}
      for (const depName of Object.keys({ ...pkg.dependencies, ...optionalDeps })) {
        const resolved = resolveDep(pkgKey, depName)
        if (!resolved) {
          if (!(depName in optionalDeps)) missing.push(`${pkgKey} -> ${depName}`)
        } else {
          walk(resolved)
        }
      }
    }

    for (const pkgName of requiredPackages) {
      const rootKey = resolveDep('', pkgName)
      assert.ok(rootKey, `Expected root lockfile entry for "${pkgName}"`)
      walk(rootKey)
    }

    assert.deepEqual(missing, [])
    assert.deepEqual(workspaceLinks, [])
    assert.deepEqual(installScripts, [])
  })

  it('installs root-only release dependencies without cross-job caches and preserves deterministic fallback', () => {
    const release = extractJobBlock(ciWorkflow, 'release')
    assert.match(release, /- name: Set up Node\.js\n\s+uses: \.\/\.github\/actions\/setup-node\n\s+with:\n\s+install: 'false'/)
    assert.doesNotMatch(release, /cache-node-modules/)
    assert.doesNotMatch(release, /working-directory:/)
    assert.match(release, /npm clean-install --include=dev --workspaces=false --ignore-scripts --no-audit --no-fund/)
    assert.match(release, /test -x node_modules\/\.bin\/semantic-release/)
    assert.match(release, /npm clean-install --ignore-scripts/)

    const stepMatch =
      /- name: Install release dependencies\n\s+run: \|\n((?:          .*\n?)+)/.exec(release)
    assert.ok(stepMatch, 'Could not extract Install release dependencies shell step')
    const installScript = stepMatch[1].replace(/^          /gm, '')

    if (process.platform === 'win32') return

    const searchDirs = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), '/usr/bin', '/bin']
    const findHostTool = name => {
      for (const dir of searchDirs) {
        const candidate = path.join(dir, name)
        if (existsSync(candidate)) return candidate
      }
      throw new Error(`Missing host tool: ${name}`)
    }

    const runScenario = mode => {
      const tmp = mkdtempSync(path.join(tmpdir(), 'squirmy-release-install-test-'))
      try {
        const workDir = path.join(tmp, 'work')
        const binDir = path.join(tmp, 'bin')
        const logPath = path.join(tmp, 'npm.log')
        mkdirSync(workDir, { recursive: true })
        mkdirSync(binDir, { recursive: true })
        for (const tool of ['bash', 'chmod', 'mkdir']) {
          symlinkSync(findHostTool(tool), path.join(binDir, tool))
        }
        const bashPath = path.join(binDir, 'bash')
        const npmStub = path.join(binDir, 'npm')
        writeFileSync(
          npmStub,
          `#!${bashPath}
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(logPath)}
if [[ "$*" == *"--workspaces=false"* ]]; then
  case ${JSON.stringify(mode)} in
    fast-ok)
      mkdir -p node_modules/.bin
      printf '#!%s\\nexit 0\\n' ${JSON.stringify(bashPath)} > node_modules/.bin/semantic-release
      chmod +x node_modules/.bin/semantic-release
      exit 0
      ;;
    root-fails|both-fail)
      exit 1
      ;;
    missing-bin)
      exit 0
      ;;
  esac
fi
if [[ ${JSON.stringify(mode)} == "both-fail" ]]; then
  exit 1
fi
mkdir -p node_modules/.bin
printf '#!%s\\nexit 0\\n' ${JSON.stringify(bashPath)} > node_modules/.bin/semantic-release
chmod +x node_modules/.bin/semantic-release
exit 0
`,
          'utf8',
        )
        chmodSync(npmStub, 0o755)

        const res = spawnSync(bashPath, ['--noprofile', '--norc', '-c', installScript], {
          cwd: workDir,
          env: { PATH: binDir },
          encoding: 'utf8',
        })
        const calls = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n') : []
        return { status: res.status, stdout: res.stdout, stderr: res.stderr, calls }
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    }

    const fast = runScenario('fast-ok')
    assert.equal(fast.status, 0, fast.stderr)
    assert.deepEqual(fast.calls, ['clean-install --include=dev --workspaces=false --ignore-scripts --no-audit --no-fund'])
    assert.doesNotMatch(fast.stdout, /::warning::/)

    const fallbackOnError = runScenario('root-fails')
    assert.equal(fallbackOnError.status, 0, fallbackOnError.stderr)
    assert.deepEqual(fallbackOnError.calls, [
      'clean-install --include=dev --workspaces=false --ignore-scripts --no-audit --no-fund',
      'clean-install --ignore-scripts',
    ])
    assert.match(fallbackOnError.stdout, /::warning::Root-only release install failed; falling back to full locked install\./)

    const fallbackOnMissingBin = runScenario('missing-bin')
    assert.equal(fallbackOnMissingBin.status, 0, fallbackOnMissingBin.stderr)
    assert.deepEqual(fallbackOnMissingBin.calls, [
      'clean-install --include=dev --workspaces=false --ignore-scripts --no-audit --no-fund',
      'clean-install --ignore-scripts',
    ])
    assert.match(fallbackOnMissingBin.stdout, /::warning::Root-only release install failed; falling back to full locked install\./)

    const bothFail = runScenario('both-fail')
    assert.equal(bothFail.status, 1)
    assert.deepEqual(bothFail.calls, [
      'clean-install --include=dev --workspaces=false --ignore-scripts --no-audit --no-fund',
      'clean-install --ignore-scripts',
    ])
  })
})

describe('desktop.yml prebuilt, platform, and publish gate contracts', () => {
  it('wires prepare outputs and skips build-app only when prebuilt_app_artifact is provided', () => {
    const prepare = extractJobBlock(desktopWorkflow, 'prepare')
    assert.match(prepare, /should_publish: \$\{\{ steps\.meta\.outputs\.should_publish \}\}/)
    assert.match(prepare, /prebuilt_app_artifact: \$\{\{ steps\.meta\.outputs\.prebuilt_app_artifact \}\}/)

    const buildApp = extractJobBlock(desktopWorkflow, 'build-app')
    assert.deepEqual(extractJobNeeds(buildApp, 'build-app'), ['prepare'])
    assert.equal(extractJobIf(buildApp, 'build-app'), "needs.prepare.outputs.prebuilt_app_artifact == ''")
    assert.match(buildApp, /name: server-app-dist/)
  })

  it('requires build-app success when prebuilt is omitted and allows skipped build-app only with prebuilt', () => {
    const expectedPlatformGate =
      "!failure() && !cancelled() && needs.prepare.result == 'success' && " +
      "(needs.build-app.result == 'success' || (needs.build-app.result == 'skipped' && needs.prepare.outputs.prebuilt_app_artifact != ''))"

    for (const platform of ['macos', 'windows', 'linux']) {
      const block = extractJobBlock(desktopWorkflow, platform)
      assert.deepEqual(extractJobNeeds(block, platform), ['prepare', 'build-app'])
      assert.equal(extractJobIf(block, platform), expectedPlatformGate)
      assert.match(block, /environment:\n\s+name: desktop-release/)
      assert.match(block, /name: \$\{\{ needs\.prepare\.outputs\.prebuilt_app_artifact \|\| 'server-app-dist' \}\}/)
    }
  })

  it('guards publish explicitly against skipped build-app while failing closed on any platform or prepare issue', () => {
    const publish = extractJobBlock(desktopWorkflow, 'publish')
    assert.match(publish, /^    name: Publish$/m)
    assert.deepEqual(extractJobNeeds(publish, 'publish'), ['prepare', 'macos', 'windows', 'linux'])
    assert.equal(
      extractJobIf(publish, 'publish'),
      "!failure() && !cancelled() && " +
        "needs.prepare.result == 'success' && " +
        "needs.macos.result == 'success' && " +
        "needs.windows.result == 'success' && " +
        "needs.linux.result == 'success'",
    )
    assert.match(publish, /environment:\n\s+name: desktop-release/)
    assert.match(publish, /permissions:\n\s+contents: write/)
    assert.match(
      publish,
      /- name: Publish assets to GitHub Release\n\s+if: needs\.prepare\.outputs\.should_publish == 'true'/,
    )
  })
})
