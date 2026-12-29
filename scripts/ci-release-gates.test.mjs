import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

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
