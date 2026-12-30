import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { globSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { collectInstallInputs, computeNodeModulesKeyHash } from './ci-node-modules-key.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scriptPath = path.join(repoRoot, 'scripts/ci-node-modules-key.mjs')

function makeFixtureRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-nm-key-test-'))
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'fixture',
    workspaces: ['apps/*', 'packages/*', 'adapters/*'],
    devDependencies: {
      'vendored-tool': 'file:apps/desktop/vendor/tool',
    },
  }))
  writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}')
  mkdirSync(path.join(dir, 'apps/desktop/vendor/tool'), { recursive: true })
  writeFileSync(path.join(dir, 'apps/desktop/vendor/tool/package.json'), '{"name":"vendored-tool"}')
  writeFileSync(path.join(dir, 'apps/desktop/vendor/tool/index.cjs'), 'module.exports = 1\n')
  mkdirSync(path.join(dir, 'packages/alpha'), { recursive: true })
  writeFileSync(path.join(dir, 'packages/alpha/package.json'), '{"name":"@fixture/pkg","version":"0.0.0"}')
  mkdirSync(path.join(dir, 'patches'), { recursive: true })
  writeFileSync(path.join(dir, 'patches/demo+1.0.0.patch'), '--- a\n+++ b\n')
  return dir
}

describe('ci-node-modules-key', () => {
  it('covers every current workspace manifest, vendored file: dependency, and patch in the repository', () => {
    const rootManifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
    const expectedWorkspaces = (rootManifest.workspaces ?? [])
      .flatMap(pattern => globSync(`${pattern.replace(/\/+$/, '')}/package.json`, { cwd: repoRoot }))
      .map(p => p.split(path.sep).join('/'))
      .sort()
    const expectedVendor = globSync('apps/desktop/vendor/appdmg-image-size/**/*', { cwd: repoRoot })
      .map(p => p.split(path.sep).join('/'))
      .filter(p => !p.endsWith('/'))
      .sort()
    const expectedPatches = globSync('patches/**/*', { cwd: repoRoot })
      .map(p => p.split(path.sep).join('/'))
      .filter(p => !p.endsWith('/'))
      .sort()

    const allInputs = collectInstallInputs(repoRoot, { cacheScope: 'all', ignoreScripts: 'false' })
    assert.deepEqual(allInputs.missing, [])
    assert.ok(allInputs.files.includes('package.json'))
    assert.ok(allInputs.files.includes('package-lock.json'))
    for (const manifest of expectedWorkspaces) {
      assert.ok(allInputs.files.includes(manifest), `all scope missing workspace manifest ${manifest}`)
    }
    for (const vendorFile of expectedVendor) {
      assert.ok(allInputs.files.includes(vendorFile), `all scope missing vendored file: input ${vendorFile}`)
    }
    for (const patchFile of expectedPatches) {
      assert.ok(allInputs.files.includes(patchFile), `all scope missing patch ${patchFile}`)
    }

    const rootInputs = collectInstallInputs(repoRoot, { cacheScope: 'root', ignoreScripts: 'true' })
    assert.deepEqual(rootInputs.missing, [])
    assert.ok(rootInputs.files.includes('package.json'))
    assert.ok(rootInputs.files.includes('package-lock.json'))
    for (const vendorFile of expectedVendor) {
      assert.ok(rootInputs.files.includes(vendorFile), `root scope missing vendored file: input ${vendorFile}`)
    }
    assert.equal(rootInputs.files.some(file => file.startsWith('patches/')), false)

    const rootWithScripts = collectInstallInputs(repoRoot, { cacheScope: 'root', ignoreScripts: 'false' })
    for (const patchFile of expectedPatches) {
      assert.ok(rootWithScripts.files.includes(patchFile), `root scope with scripts enabled missing patch ${patchFile}`)
    }
  })

  it('invalidates the full key on workspace manifest edit, addition, or same-content path move without lockfile change', () => {
    const dir = makeFixtureRepo()
    try {
      const base = computeNodeModulesKeyHash(dir, { cacheScope: 'all' })

      // 1. Edit existing workspace manifest without touching package-lock.json.
      writeFileSync(path.join(dir, 'packages/alpha/package.json'), '{"name":"@fixture/pkg","version":"0.0.1"}')
      const afterEdit = computeNodeModulesKeyHash(dir, { cacheScope: 'all' })
      assert.notEqual(afterEdit, base)

      // 2. Move/rename workspace directory with identical manifest contents.
      renameSync(path.join(dir, 'packages/alpha'), path.join(dir, 'packages/beta'))
      const afterMove = computeNodeModulesKeyHash(dir, { cacheScope: 'all' })
      assert.notEqual(afterMove, afterEdit)

      // 3. Add a brand-new workspace without touching package-lock.json.
      mkdirSync(path.join(dir, 'apps/new-app'), { recursive: true })
      writeFileSync(path.join(dir, 'apps/new-app/package.json'), '{"name":"@fixture/new-app"}')
      const afterAdd = computeNodeModulesKeyHash(dir, { cacheScope: 'all' })
      assert.notEqual(afterAdd, afterMove)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('invalidates both root and full keys on .npmrc and vendored file: edits or same-content path moves', () => {
    const dir = makeFixtureRepo()
    try {
      const rootBase = computeNodeModulesKeyHash(dir, { cacheScope: 'root', ignoreScripts: 'true' })
      const allBase = computeNodeModulesKeyHash(dir, { cacheScope: 'all', ignoreScripts: 'false' })

      // 1. Adding root .npmrc changes both keys.
      writeFileSync(path.join(dir, '.npmrc'), 'legacy-peer-deps=true\n')
      const rootNpmrc = computeNodeModulesKeyHash(dir, { cacheScope: 'root', ignoreScripts: 'true' })
      const allNpmrc = computeNodeModulesKeyHash(dir, { cacheScope: 'all', ignoreScripts: 'false' })
      assert.notEqual(rootNpmrc, rootBase)
      assert.notEqual(allNpmrc, allBase)

      // 2. Editing a vendored file: dependency changes both keys.
      writeFileSync(path.join(dir, 'apps/desktop/vendor/tool/index.cjs'), 'module.exports = 2\n')
      const rootVendorEdit = computeNodeModulesKeyHash(dir, { cacheScope: 'root', ignoreScripts: 'true' })
      const allVendorEdit = computeNodeModulesKeyHash(dir, { cacheScope: 'all', ignoreScripts: 'false' })
      assert.notEqual(rootVendorEdit, rootNpmrc)
      assert.notEqual(allVendorEdit, allNpmrc)

      // 3. Moving a vendored file with identical contents changes both keys.
      renameSync(
        path.join(dir, 'apps/desktop/vendor/tool/index.cjs'),
        path.join(dir, 'apps/desktop/vendor/tool/alt.cjs'),
      )
      const rootVendorMove = computeNodeModulesKeyHash(dir, { cacheScope: 'root', ignoreScripts: 'true' })
      const allVendorMove = computeNodeModulesKeyHash(dir, { cacheScope: 'all', ignoreScripts: 'false' })
      assert.notEqual(rootVendorMove, rootVendorEdit)
      assert.notEqual(allVendorMove, allVendorEdit)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('produces matching 32-hex CLI output and varies across install flags', () => {
    const cli = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CACHE_SCOPE: 'all',
        INSTALL_ARGS: '',
        IGNORE_SCRIPTS: 'false',
        REBUILD_PACKAGES: '',
        SKIP_ELECTRON_DOWNLOAD: 'true',
      },
    })
    assert.equal(cli.status, 0, cli.stderr)
    assert.match(cli.stdout, /^[0-9a-f]{32}$/)
    assert.equal(
      cli.stdout,
      computeNodeModulesKeyHash(repoRoot, { cacheScope: 'all', skipElectronDownload: 'true' }),
    )
    assert.notEqual(
      cli.stdout,
      computeNodeModulesKeyHash(repoRoot, { cacheScope: 'all', skipElectronDownload: 'false' }),
    )
  })
})
