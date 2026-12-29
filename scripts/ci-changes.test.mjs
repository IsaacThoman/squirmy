import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ALL_TRUE_OUTPUTS,
  decide,
  OUTPUT_KEYS,
  parseNulSeparatedPaths,
  readWorkspaces,
} from './ci-changes.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workflowPath = path.join(repoRoot, '.github/workflows/ci.yml')
const actionPath = path.join(repoRoot, '.github/actions/ci-changes/action.yml')
const dockerfilePath = path.join(repoRoot, 'Dockerfile')

const ALL_FALSE_OUTPUTS = Object.freeze({
  typecheck: false,
  build: false,
  docs: false,
  image: false,
  test_server: false,
  test_web: false,
  test_client: false,
})

function expectedOutputs(overrides = {}) {
  return { ...ALL_FALSE_OUTPUTS, ...overrides }
}

/** Extracts an indented YAML block scalar starting after `headerPattern`. */
function extractBlockScalar(yaml, headerPattern) {
  const match = headerPattern.exec(yaml)
  assert.ok(match, `Could not find YAML block matching ${headerPattern}`)
  const afterHeader = yaml.slice(match.index + match[0].length)
  const lines = afterHeader.split('\n')
  const collected = []
  let baseIndent = null

  for (const line of lines) {
    if (line.trim() === '') {
      if (baseIndent !== null) collected.push('')
      continue
    }
    const indent = line.match(/^\s*/)[0].length
    if (baseIndent === null) {
      baseIndent = indent
    } else if (indent < baseIndent) {
      break
    }
    collected.push(line.slice(baseIndent))
  }
  return collected.join('\n').trimEnd()
}

/** Extracts the YAML section for a single top-level job under `jobs:`. */
function extractJobBlock(workflow, jobId) {
  const re = new RegExp(`^  ${jobId}:\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:|$(?!\\n))`, 'm')
  const match = re.exec(workflow)
  assert.ok(match, `Could not find job "${jobId}" in ci.yml`)
  return match[1]
}

function runGit(cwd, args, extraEnv = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...extraEnv,
    },
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr || result.stdout}`)
  }
  return result.stdout.trim()
}

function parseKeyValueOutput(text) {
  const parsed = {}
  for (const line of text.split('\n').filter(Boolean)) {
    const eq = line.indexOf('=')
    assert.ok(eq > 0, `Expected key=value line, got: ${line}`)
    parsed[line.slice(0, eq)] = line.slice(eq + 1)
  }
  return parsed
}

/** Seeds a minimal valid fixture repo with the real workspace manifests and CI routing scripts. */
function seedGitFixtureRepo(dir) {
  const toCopy = [
    'package.json',
    'scripts/ci-test-lanes.mjs',
    'scripts/ci-changes.mjs',
    'scripts/run-workspaces.mjs',
    '.github/actions/ci-changes/action.yml',
  ]
  for (const rel of toCopy) {
    const dst = path.join(dir, rel)
    mkdirSync(path.dirname(dst), { recursive: true })
    cpSync(path.join(repoRoot, rel), dst)
  }

  for (const ws of readWorkspaces(repoRoot)) {
    const src = path.join(repoRoot, ws.dir, 'package.json')
    const dst = path.join(dir, ws.dir, 'package.json')
    mkdirSync(path.dirname(dst), { recursive: true })
    cpSync(src, dst)
  }

  mkdirSync(path.join(dir, 'apps/mobile/src'), { recursive: true })
  mkdirSync(path.join(dir, 'apps/server/src'), { recursive: true })
  mkdirSync(path.join(dir, 'apps/web/src'), { recursive: true })
  mkdirSync(path.join(dir, 'docs'), { recursive: true })
  writeFileSync(path.join(dir, 'apps/mobile/src/keep.ts'), 'export const keep = 1\n')
  writeFileSync(path.join(dir, 'apps/server/src/old.ts'), 'export const old = 1\n')
  writeFileSync(path.join(dir, 'docs/index.md'), '# Docs\n')

  runGit(dir, ['init', '-b', 'dev'])
  runGit(dir, ['add', '.'])
  runGit(dir, ['commit', '-m', 'chore: initial base'])
}

function runActionScript(cwd, envOverrides = {}) {
  const actionYaml = readFileSync(actionPath, 'utf8')
  const script = extractBlockScalar(actionYaml, /run:\s*\|\n/)
  const tempDir = mkdtempSync(path.join(tmpdir(), 'squirmy-action-io-'))
  const githubOutput = path.join(tempDir, 'github-output')
  writeFileSync(githubOutput, '')

  try {
    const result = spawnSync('bash', ['-c', script], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: githubOutput,
        RUNNER_TEMP: tempDir,
        ...envOverrides,
      },
    })
    const outputText = readFileSync(githubOutput, 'utf8')
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      outputText,
      outputs: outputText.trim() ? parseKeyValueOutput(outputText) : {},
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

describe('ci-changes routing decision matrix', () => {
  const workspaces = readWorkspaces(repoRoot)

  const routingCases = [
    {
      name: 'docs-only markdown change runs Docs only',
      files: ['docs/use/web.md'],
      expected: expectedOutputs({ docs: true }),
      everything: false,
    },
    {
      name: 'docs VitePress config change runs Docs only',
      files: ['docs/.vitepress/config.ts'],
      expected: expectedOutputs({ docs: true }),
      everything: false,
    },
    {
      name: 'root AGENTS.md / README.md / LICENSE skip gated jobs (Lint always runs)',
      files: ['AGENTS.md', 'README.md', 'LICENSE'],
      expected: expectedOutputs(),
      everything: false,
    },
    {
      name: 'apps/mobile change runs typecheck, build, and test_client only',
      files: ['apps/mobile/src/player/PlayerScreen.tsx'],
      expected: expectedOutputs({ typecheck: true, build: true, test_client: true }),
      everything: false,
    },
    {
      name: 'apps/mobile + docs runs typecheck, build, docs, and test_client',
      files: ['apps/mobile/src/player/PlayerScreen.tsx', 'docs/use/ios.md'],
      expected: expectedOutputs({ typecheck: true, build: true, docs: true, test_client: true }),
      everything: false,
    },
    {
      name: 'apps/watch change runs typecheck, build, and test_client via mobile plugin tests',
      files: ['apps/watch/project.json'],
      expected: expectedOutputs({ typecheck: true, build: true, test_client: true }),
      everything: false,
    },
    {
      name: 'apps/clip change runs typecheck, build, and test_client via mobile bridge/plugin tests',
      files: ['apps/clip/bridge/bridge.js'],
      expected: expectedOutputs({ typecheck: true, build: true, test_client: true }),
      everything: false,
    },
    {
      name: 'apps/clip Swift view change runs typecheck, build, and test_client',
      files: ['apps/clip/Views/RemoteView.swift'],
      expected: expectedOutputs({ typecheck: true, build: true, test_client: true }),
      everything: false,
    },
    {
      name: 'apps/desktop source change runs typecheck, build, and test_client only',
      files: ['apps/desktop/src/main.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, test_client: true }),
      everything: false,
    },
    {
      name: 'apps/web change runs typecheck, build, image, test_web, and test_client (desktop cross-app imports)',
      files: ['apps/web/src/lib/desktop.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, image: true, test_web: true, test_client: true }),
      everything: false,
    },
    {
      name: 'apps/server change runs typecheck, build, image, and test_server only',
      files: ['apps/server/src/modules/catalog/routes.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, image: true, test_server: true }),
      everything: false,
    },
    {
      name: 'apps/server test fixture change runs server checks and image',
      files: ['apps/server/src/test/audio.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, image: true, test_server: true }),
      everything: false,
    },
    {
      name: 'apps/speaker change runs typecheck, build, test_server (devDep), and test_client',
      files: ['apps/speaker/src/main.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, test_server: true, test_client: true }),
      everything: false,
    },
    {
      name: 'adapters/cold-storage change runs typecheck, build, and test_server only',
      files: ['adapters/cold-storage/src/index.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, test_server: true }),
      everything: false,
    },
    {
      name: 'adapters/mock change runs typecheck, build, test_server, test_web, and test_client (via web->desktop)',
      files: ['adapters/mock/src/index.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, test_server: true, test_web: true, test_client: true }),
      everything: false,
    },
    {
      name: 'adapters/kit change fans out to all test lanes without image or docs',
      files: ['adapters/kit/src/index.ts'],
      expected: expectedOutputs({ typecheck: true, build: true, test_server: true, test_web: true, test_client: true }),
      everything: false,
    },
    {
      name: 'packages/visualizers change runs web, client, typecheck, build, and image',
      files: ['packages/visualizers/visualizer.frag'],
      expected: expectedOutputs({ typecheck: true, build: true, image: true, test_web: true, test_client: true }),
      everything: false,
    },
    {
      name: 'packages/contracts change fans out to all workspaces and image (skips docs)',
      files: ['packages/contracts/src/session.ts'],
      expected: expectedOutputs({
        typecheck: true,
        build: true,
        image: true,
        test_server: true,
        test_web: true,
        test_client: true,
      }),
      everything: false,
    },
    {
      name: 'packages/client-core change fans out to all workspaces and image (skips docs)',
      files: ['packages/client-core/src/api/client.ts'],
      expected: expectedOutputs({
        typecheck: true,
        build: true,
        image: true,
        test_server: true,
        test_web: true,
        test_client: true,
      }),
      everything: false,
    },
  ]

  for (const tc of routingCases) {
    it(tc.name, () => {
      const result = decide(tc.files, workspaces)
      assert.equal(result.everything, tc.everything)
      assert.deepEqual(result.outputs, tc.expected)
    })
  }

  const failOpenPaths = [
    ['root package.json', ['package.json']],
    ['workspace package.json', ['apps/mobile/package.json']],
    ['package-lock.json', ['package-lock.json']],
    ['oxlint config', ['.oxlintrc.json']],
    ['Dockerfile', ['Dockerfile']],
    ['.dockerignore', ['.dockerignore']],
    ['release.config.mjs', ['release.config.mjs']],
    ['.gitignore', ['.gitignore']],
    ['patches/', ['patches/expo-blur+58.0.6.patch']],
    ['scripts/', ['scripts/ci-changes.mjs']],
    ['scripts/prune-node-modules.mjs', ['scripts/prune-node-modules.mjs']],
    ['ci workflow', ['.github/workflows/ci.yml']],
    ['other workflow', ['.github/workflows/apple.yml']],
    ['setup-node action', ['.github/actions/setup-node/action.yml']],
    ['ci-changes action', ['.github/actions/ci-changes/action.yml']],
    ['audio tools script', ['.github/scripts/setup-audio-tools.sh']],
    ['apps/desktop/vendor/', ['apps/desktop/vendor/appdmg-image-size/index.cjs']],
    ['apps/server/vitest.config.ts (asserted by ci-test-lanes.test.mjs in test-client)', ['apps/server/vitest.config.ts']],
    ['packaging/ (conservative fail-open)', ['packaging/macos/build-dmg.sh']],
    ['site/ (conservative fail-open)', ['site/index.html']],
    ['Dockerfile.site (conservative fail-open)', ['Dockerfile.site']],
    ['assets/ (conservative fail-open)', ['assets/brand/logo.svg']],
    ['compose.yaml (conservative fail-open)', ['compose.yaml']],
    ['apps/relay Go module (conservative fail-open)', ['apps/relay/main.go']],
    ['apps/tray Go module (conservative fail-open)', ['apps/tray/main.go']],
    ['packages/relay-go Go module (conservative fail-open)', ['packages/relay-go/client.go']],
    ['similarly-prefixed unknown app dir', ['apps/mobile-next/src/index.ts']],
    ['unrecognized root file', ['unknown.txt']],
    ['mixed known + unknown path', ['docs/use/web.md', 'site/index.html']],
    ['unsafe absolute path', ['/etc/passwd']],
    ['unsafe parent traversal', ['apps/mobile/../../Dockerfile']],
    ['unsafe backslash path', ['apps\\mobile\\src\\index.ts']],
  ]

  for (const [label, files] of failOpenPaths) {
    it(`fails open on ${label}`, () => {
      const result = decide(files, workspaces)
      assert.equal(result.everything, true)
      assert.deepEqual(result.outputs, ALL_TRUE_OUTPUTS)
      assert.ok(result.failOpenReasons.length > 0)
    })
  }

  it('fails open on null, undefined, empty diff, or explicit --full', () => {
    for (const [files, opts] of [
      [null, {}],
      [undefined, {}],
      [[], {}],
      [['docs/use/web.md'], { full: true }],
    ]) {
      const result = decide(files, workspaces, opts)
      assert.equal(result.everything, true)
      assert.deepEqual(result.outputs, ALL_TRUE_OUTPUTS)
    }
  })

  it('parses NUL-separated paths including spaces, quotes, and UTF-8 without mangling', () => {
    const raw = 'docs/café "quoted" file.md\0apps/mobile/src/my file.ts\0'
    assert.deepEqual(parseNulSeparatedPaths(raw), [
      'docs/café "quoted" file.md',
      'apps/mobile/src/my file.ts',
    ])
  })

  it('fails open if an affected testable workspace has no test lane assignment', () => {
    const customWorkspaces = [
      { name: '@fixture/orphan', dir: 'packages/orphan', hasTest: true, deps: [] },
    ]
    const emptyLanes = {
      server: { sharded: '', extraOnLastShard: [] },
      web: { workspaces: [] },
      client: { workspaces: [] },
    }
    const result = decide(['packages/orphan/src/index.ts'], customWorkspaces, { lanes: emptyLanes })
    assert.equal(result.everything, true)
    assert.deepEqual(result.outputs, ALL_TRUE_OUTPUTS)
  })
})

describe('repository and workflow contracts', () => {
  const workspaces = readWorkspaces(repoRoot)
  const workflow = readFileSync(workflowPath, 'utf8')
  const actionYaml = readFileSync(actionPath, 'utf8')

  it('covers every non-stage COPY source path in Dockerfile with image=true', () => {
    const dockerfile = readFileSync(dockerfilePath, 'utf8')
    const copiedSources = []
    for (const line of dockerfile.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('COPY ')) continue
      const tokens = trimmed.split(/\s+/).slice(1)
      if (tokens.some(token => token.startsWith('--from='))) continue
      const positional = tokens.filter(token => !token.startsWith('--'))
      // All tokens except the final destination are source paths in build context.
      for (const source of positional.slice(0, -1)) {
        copiedSources.push(source.replace(/\/+$/, ''))
      }
    }
    assert.ok(copiedSources.length >= 10, `expected >=10 COPY sources in Dockerfile, got ${copiedSources.length}`)

    for (const source of new Set(copiedSources)) {
      const probe = source.includes('.') ? source : `${source}/probe.ts`
      const decision = decide([probe], workspaces)
      assert.equal(
        decision.outputs.image,
        true,
        `Dockerfile COPY source "${source}" (probe "${probe}") must set image=true`,
      )
    }
  })

  it('covers known explicit cross-app reads (desktop->web, desktop->mobile, mobile->watch, mobile->clip, web->visualizers)', () => {
    const desktopTsconfig = readFileSync(path.join(repoRoot, 'apps/desktop/tsconfig.json'), 'utf8')
    assert.match(desktopTsconfig, /\.\.\/web\/src\/\*/)
    const desktopGlobals = readFileSync(path.join(repoRoot, 'apps/desktop/src/globals.d.ts'), 'utf8')
    assert.match(desktopGlobals, /\.\.\/\.\.\/web\/src\/lib\/desktop/)
    assert.equal(decide(['apps/web/src/lib/desktop.ts'], workspaces).outputs.test_client, true)

    const vendorCheck = readFileSync(path.join(repoRoot, 'apps/desktop/vendor/appdmg-image-size/check.cjs'), 'utf8')
    assert.match(vendorCheck, /\.\.\/\.\.\/\.\.\/mobile\/assets\/icon\.png/)
    assert.equal(decide(['apps/mobile/assets/icon.png'], workspaces).outputs.test_client, true)

    assert.equal(decide(['apps/watch/project.json'], workspaces).outputs.test_client, true)
    assert.equal(decide(['apps/watch/SquirmyKit/Sources/SquirmyKit/Models/Session.swift'], workspaces).outputs.test_client, true)
    assert.equal(decide(['apps/clip/bridge/bridge.js'], workspaces).outputs.test_client, true)
    assert.equal(decide(['apps/clip/Views/RemoteView.swift'], workspaces).outputs.test_client, true)

    const visualizerDecision = decide(['packages/visualizers/milkdrop/manifest.js'], workspaces)
    assert.equal(visualizerDecision.outputs.test_web, true)
    assert.equal(visualizerDecision.outputs.test_client, true)
    assert.equal(visualizerDecision.outputs.image, true)

    const lanesTest = readFileSync(path.join(repoRoot, 'scripts/ci-test-lanes.test.mjs'), 'utf8')
    assert.match(lanesTest, /apps\/server\/vitest\.config\.ts/)
    const vitestConfigDecision = decide(['apps/server/vitest.config.ts'], workspaces)
    assert.equal(vitestConfigDecision.everything, true)
    assert.equal(vitestConfigDecision.outputs.test_client, true)
  })

  it('preserves job names, lint t=0 start, PR-to-dev-only routing, cache writers, permissions, and release gate', () => {
    assert.match(workflow, /^permissions:\n  contents: read$/m)
    assert.match(
      workflow,
      /group: \$\{\{ github\.event_name == 'pull_request' && format\('ci-\{0\}', github\.event\.pull_request\.number\) \|\| format\('ci-\{0\}', github\.ref\) \}\}\n  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/,
    )

    // No external GitHub API / token usage in change detection.
    const changesJob = extractJobBlock(workflow, 'changes')
    assert.match(changesJob, /if: github\.event_name == 'pull_request' && github\.base_ref == 'dev'/)
    assert.match(changesJob, /fetch-depth: 2/)
    assert.match(changesJob, /persist-credentials: false/)
    assert.doesNotMatch(changesJob, /GITHUB_TOKEN|GH_TOKEN|gh api|api\.github\.com/)
    assert.doesNotMatch(actionYaml, /GITHUB_TOKEN|GH_TOKEN|gh api|api\.github\.com/)
    assert.match(actionYaml, /set -euo pipefail/)
    for (const key of OUTPUT_KEYS) {
      assert.match(changesJob, new RegExp(`${key}: \\$\\{\\{ steps\\.detect\\.outputs\\.${key} \\}\\}`))
    }

    // Lint must remain unchained so it starts at t=0.
    const lintJob = extractJobBlock(workflow, 'lint')
    assert.match(lintJob, /name: Lint/)
    assert.doesNotMatch(lintJob, /^\s+needs:/m)
    assert.doesNotMatch(lintJob, /^\s+if:/m)

    // All 7 gated jobs keep exact check names and fail-open conditions.
    const gated = [
      ['typecheck', 'Typecheck', 'typecheck'],
      ['build', 'Build', 'build'],
      ['docs', 'Docs', 'docs'],
      ['test-server', 'Tests \\(server \\$\\{\\{ matrix\\.shard \\}\\}/3\\)', 'test_server'],
      ['test-web', 'Tests \\(web \\$\\{\\{ matrix\\.shard \\}\\}/2\\)', 'test_web'],
      ['test-client', 'Tests \\(mobile & packages\\)', 'test_client'],
      ['image', 'Docker image', 'image'],
    ]
    for (const [jobId, expectedName, outputKey] of gated) {
      const block = extractJobBlock(workflow, jobId)
      assert.match(block, new RegExp(`name: ${expectedName}`))
      assert.match(block, /needs:\n\s+- changes/)
      assert.match(
        block,
        new RegExp(
          `if: \\$\\{\\{ !cancelled\\(\\) && \\(needs\\.changes\\.result != 'success' \\|\\| needs\\.changes\\.outputs\\.${outputKey} != 'false'\\) \\}\\}`,
        ),
      )
    }

    // On-push cache writers are preserved (both #999 node_modules writers and #1010 audio tools writer).
    assert.match(extractJobBlock(workflow, 'typecheck'), /save-cache: \$\{\{ github\.event_name == 'push' \}\}/)
    assert.match(extractJobBlock(workflow, 'docs'), /save-cache: \$\{\{ github\.event_name == 'push' \}\}/)
    assert.match(
      extractJobBlock(workflow, 'test-server'),
      /if: github\.event_name == 'push' && matrix\.shard == 1 && steps\.audio_tools_cache\.outputs\.cache-hit != 'true'/,
    )

    // test-client runs ci-changes.test.mjs alongside ci-test-lanes and setup-audio-tools tests.
    assert.match(extractJobBlock(workflow, 'test-client'), /scripts\/ci-changes\.test\.mjs/)
    // test-server shard 1 also runs ci-test-lanes.test.mjs so server-only PRs still verify
    // server test-file discovery and shard invariants when test-client is intentionally skipped.
    assert.match(
      extractJobBlock(workflow, 'test-server'),
      /if: matrix\.shard == 1\n\s+run: node --test scripts\/ci-test-lanes\.test\.mjs/,
    )

    // Release gate stays main-push only with explicit fail-closed status checks (avoiding
    // GitHub Actions' implicit transitive success() seeing the intentionally skipped changes job).
    const releaseJob = extractJobBlock(workflow, 'release')
    assert.match(releaseJob, /!failure\(\) && !cancelled\(\)/)
    assert.match(releaseJob, /github\.event_name == 'push' &&/)
    assert.match(releaseJob, /github\.ref == 'refs\/heads\/main' &&/)
    for (const dep of ['lint', 'typecheck', 'build', 'docs', 'test', 'image']) {
      assert.match(releaseJob, new RegExp(`needs\\.${dep}\\.result == 'success'`))
    }
    assert.match(releaseJob, /needs:\n\s+- lint\n\s+- typecheck\n\s+- build\n\s+- docs\n\s+- test\n\s+- image/)
  })

  it('covers local helpers transitively imported by scripts/ci-changes.mjs in sparse-checkout and routing', () => {
    const changesJob = extractJobBlock(workflow, 'changes')
    const sparseSet = new Set(
      extractBlockScalar(changesJob, /sparse-checkout:\s*\|\n/)
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean),
    )

    const seen = new Set()
    const stack = ['scripts/ci-changes.mjs']
    while (stack.length > 0) {
      const relPath = stack.pop()
      if (seen.has(relPath)) continue
      seen.add(relPath)

      assert.ok(sparseSet.has(`/${relPath}`), `changes sparse-checkout must include "/${relPath}"`)
      assert.equal(decide([relPath], workspaces).everything, true)

      const source = readFileSync(path.join(repoRoot, relPath), 'utf8')
      for (const match of source.matchAll(/(?:import|export)\s+[^'"]*?\s+from\s+['"](\.[^'"]+)['"]/g)) {
        stack.push(
          path.relative(repoRoot, path.resolve(path.dirname(path.join(repoRoot, relPath)), match[1]))
            .split(path.sep)
            .join('/'),
        )
      }
    }

    assert.ok(seen.has('scripts/ci-test-lanes.mjs'))
    assert.ok(seen.has('scripts/run-workspaces.mjs'))
  })
})

describe('Tests aggregate gate script matrix (real bash + jq execution)', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const testJob = extractJobBlock(workflow, 'test')
  const cancelStepScript = extractBlockScalar(
    testJob,
    /- name: Fail closed if workflow run was cancelled\n\s+if: \$\{\{ cancelled\(\) \}\}\n\s+run:\s*\|\n/,
  )
  const gateScript = extractBlockScalar(
    testJob,
    /- name: Require all expected test lanes to pass[\s\S]*?run:\s*\|\n/,
  )

  function runGate({ needs, routingExpected, runCancelled = false }) {
    if (runCancelled) {
      return spawnSync('bash', ['-euo', 'pipefail', '-c', cancelStepScript], { encoding: 'utf8' })
    }
    return spawnSync('bash', ['-euo', 'pipefail', '-c', gateScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        RESULTS: JSON.stringify(needs),
        ROUTING_EXPECTED: String(routingExpected),
      },
    })
  }

  it('keeps explicit step-level cancelled() and !cancelled() guards on Tests gate', () => {
    assert.match(testJob, /if: \$\{\{ always\(\) \}\}/)
    assert.match(testJob, /if: \$\{\{ cancelled\(\) \}\}/)
    assert.match(testJob, /if: \$\{\{ !cancelled\(\) \}\}/)
    assert.doesNotMatch(testJob, /env:[\s\S]*?cancelled\(\)/)
  })

  const allTrue = { test_server: 'true', test_web: 'true', test_client: 'true' }

  const matrix = [
    // Non-routed events: push to dev, push to main, workflow_dispatch, PR to main.
    {
      name: 'non-routed (push/main-PR/dispatch): passes when changes skipped and all 3 lanes succeed',
      routingExpected: false,
      needs: {
        changes: { result: 'skipped', outputs: {} },
        'test-server': { result: 'success', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: true,
    },
    {
      name: 'non-routed: FAILS if any lane is skipped even with false output',
      routingExpected: false,
      needs: {
        changes: { result: 'skipped', outputs: { test_server: 'false', test_web: 'true', test_client: 'true' } },
        'test-server': { result: 'skipped', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'non-routed: FAILS if any lane fails',
      routingExpected: false,
      needs: {
        changes: { result: 'skipped', outputs: {} },
        'test-server': { result: 'failure', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'non-routed: FAILS if any lane is cancelled',
      routingExpected: false,
      needs: {
        changes: { result: 'skipped', outputs: {} },
        'test-server': { result: 'cancelled', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'non-routed: FAILS if changes unexpectedly ran instead of skipping',
      routingExpected: false,
      needs: {
        changes: { result: 'success', outputs: allTrue },
        'test-server': { result: 'success', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    // Routed events: pull_request targeting dev.
    {
      name: 'PR-to-dev: passes when all 3 lanes run and succeed',
      routingExpected: true,
      needs: {
        changes: { result: 'success', outputs: allTrue },
        'test-server': { result: 'success', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: true,
    },
    {
      name: 'PR-to-dev (mobile-only): passes when server and web are explicitly skipped and client passes',
      routingExpected: true,
      needs: {
        changes: { result: 'success', outputs: { test_server: 'false', test_web: 'false', test_client: 'true' } },
        'test-server': { result: 'skipped', outputs: {} },
        'test-web': { result: 'skipped', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: true,
    },
    {
      name: 'PR-to-dev (docs-only): passes when all 3 test lanes are explicitly false and skipped',
      routingExpected: true,
      needs: {
        changes: { result: 'success', outputs: { test_server: 'false', test_web: 'false', test_client: 'false' } },
        'test-server': { result: 'skipped', outputs: {} },
        'test-web': { result: 'skipped', outputs: {} },
        'test-client': { result: 'skipped', outputs: {} },
      },
      pass: true,
    },
    {
      name: 'PR-to-dev: FAILS when a lane skips despite detector output being true (accidental skip)',
      routingExpected: true,
      needs: {
        changes: { result: 'success', outputs: { test_server: 'true', test_web: 'false', test_client: 'true' } },
        'test-server': { result: 'skipped', outputs: {} },
        'test-web': { result: 'skipped', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'PR-to-dev: FAILS when a lane skips with missing/empty detector output',
      routingExpected: true,
      needs: {
        changes: { result: 'success', outputs: { test_web: 'false', test_client: 'true' } },
        'test-server': { result: 'skipped', outputs: {} },
        'test-web': { result: 'skipped', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'PR-to-dev: FAILS when changes fails even if all 3 lanes ran and passed via fail-open',
      routingExpected: true,
      needs: {
        changes: { result: 'failure', outputs: {} },
        'test-server': { result: 'success', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'PR-to-dev: FAILS when changes was skipped unexpectedly',
      routingExpected: true,
      needs: {
        changes: { result: 'skipped', outputs: {} },
        'test-server': { result: 'success', outputs: {} },
        'test-web': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'PR-to-dev: FAILS when a lane fails or is cancelled',
      routingExpected: true,
      needs: {
        changes: { result: 'success', outputs: { test_server: 'false', test_web: 'false', test_client: 'true' } },
        'test-server': { result: 'skipped', outputs: {} },
        'test-web': { result: 'skipped', outputs: {} },
        'test-client': { result: 'cancelled', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'PR-to-dev: FAILS when RUN_CANCELLED is true even if all 3 lanes were intentionally skipped',
      routingExpected: true,
      runCancelled: true,
      needs: {
        changes: { result: 'success', outputs: { test_server: 'false', test_web: 'false', test_client: 'false' } },
        'test-server': { result: 'skipped', outputs: {} },
        'test-web': { result: 'skipped', outputs: {} },
        'test-client': { result: 'skipped', outputs: {} },
      },
      pass: false,
    },
    {
      name: 'FAILS when needs object is missing a required job key',
      routingExpected: true,
      needs: {
        changes: { result: 'success', outputs: allTrue },
        'test-server': { result: 'success', outputs: {} },
        'test-client': { result: 'success', outputs: {} },
      },
      pass: false,
    },
  ]

  for (const tc of matrix) {
    it(tc.name, () => {
      const result = runGate(tc)
      if (tc.pass) {
        assert.equal(result.status, 0, `expected gate to pass, stderr: ${result.stderr}\nstdout: ${result.stdout}`)
      } else {
        assert.notEqual(result.status, 0, `expected gate to fail closed, stdout: ${result.stdout}`)
      }
    })
  }
})

describe('real git changed-files discovery (ci-changes action integration)', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const changesJob = extractJobBlock(workflow, 'changes')
  const sparsePatterns = extractBlockScalar(changesJob, /sparse-checkout:\s*\|\n/)

  it('routes multi-commit PRs, fork merges, renames, deletions, UTF-8/quoted names, and sparse depth-2 checkouts', () => {
    const work = mkdtempSync(path.join(tmpdir(), 'squirmy-git-changes-'))
    const originDir = path.join(work, 'origin')
    const forkDir = path.join(work, 'fork')
    const sparseDir = path.join(work, 'sparse-checkout')

    try {
      mkdirSync(originDir, { recursive: true })
      seedGitFixtureRepo(originDir)
      const baseSha = runGit(originDir, ['rev-parse', 'HEAD'])

      // 1) Multi-commit PR on a separate branch: commit 1 touches server, commit 2 touches only docs.
      // Diffing HEAD^1..HEAD must catch BOTH commits (not just the last commit!).
      runGit(originDir, ['checkout', '-b', 'pr-multi'])
      writeFileSync(path.join(originDir, 'apps/server/src/new-feature.ts'), 'export const x = 1\n')
      runGit(originDir, ['add', 'apps/server/src/new-feature.ts'])
      runGit(originDir, ['commit', '-m', 'feat(server): first commit'])

      writeFileSync(path.join(originDir, 'docs/guide.md'), '# Guide\n')
      runGit(originDir, ['add', 'docs/guide.md'])
      runGit(originDir, ['commit', '-m', 'docs: second commit'])
      const multiHeadSha = runGit(originDir, ['rev-parse', 'HEAD'])

      runGit(originDir, ['checkout', 'dev'])
      runGit(originDir, ['merge', '--no-ff', '-m', 'Merge pull request #1', 'pr-multi'])
      const multiMerge = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: multiHeadSha,
      })
      assert.equal(multiMerge.status, 0, multiMerge.stderr)
      assert.deepEqual(multiMerge.outputs, {
        typecheck: 'true',
        build: 'true',
        docs: 'true',
        image: 'true',
        test_server: 'true',
        test_web: 'false',
        test_client: 'false',
      })

      // 2) Fork PR merged onto dev with special UTF-8 / quoted filename in docs/, verified via
      // the EXACT sparse-checkout patterns from ci.yml on a blobless depth-2 clone!
      runGit(originDir, ['reset', '--hard', baseSha])
      runGit(work, ['clone', originDir, forkDir])
      runGit(forkDir, ['checkout', '-b', 'fork-docs'])
      const specialDoc = 'docs/café "notes" 1.md'
      writeFileSync(path.join(forkDir, specialDoc), '# Café\n')
      runGit(forkDir, ['add', specialDoc])
      runGit(forkDir, ['commit', '-m', 'docs: add special filename from fork'])
      const forkHeadSha = runGit(forkDir, ['rev-parse', 'HEAD'])

      runGit(originDir, ['fetch', forkDir, 'fork-docs'])
      runGit(originDir, ['merge', '--no-ff', '-m', 'Merge fork PR', 'FETCH_HEAD'])
      const forkMergeSha = runGit(originDir, ['rev-parse', 'HEAD'])

      mkdirSync(sparseDir, { recursive: true })
      runGit(sparseDir, ['init'])
      runGit(sparseDir, ['remote', 'add', 'origin', `file://${originDir}`])
      runGit(sparseDir, ['fetch', '--no-tags', '--depth=2', '--filter=blob:none', 'origin', forkMergeSha])
      runGit(sparseDir, ['sparse-checkout', 'init', '--no-cone'])
      const sparseSet = spawnSync('git', ['sparse-checkout', 'set', '--no-cone', '--stdin'], {
        cwd: sparseDir,
        input: `${sparsePatterns}\n`,
        encoding: 'utf8',
      })
      assert.equal(sparseSet.status, 0, sparseSet.stderr)
      runGit(sparseDir, ['checkout', '--detach', 'FETCH_HEAD'])

      const sparseResult = runActionScript(sparseDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: forkHeadSha,
      })
      assert.equal(sparseResult.status, 0, sparseResult.stderr)
      assert.deepEqual(sparseResult.outputs, {
        typecheck: 'false',
        build: 'false',
        docs: 'true',
        image: 'false',
        test_server: 'false',
        test_web: 'false',
        test_client: 'false',
      })

      // 3) Rename across workspaces (mobile -> web): --no-renames must emit BOTH old and new paths!
      runGit(originDir, ['reset', '--hard', baseSha])
      runGit(originDir, ['checkout', '-b', 'pr-rename'])
      runGit(originDir, ['mv', 'apps/mobile/src/keep.ts', 'apps/web/src/moved.ts'])
      runGit(originDir, ['commit', '-m', 'refactor: move file across workspaces'])
      const renameHeadSha = runGit(originDir, ['rev-parse', 'HEAD'])

      runGit(originDir, ['checkout', 'dev'])
      runGit(originDir, ['merge', '--no-ff', '-m', 'Merge rename PR', 'pr-rename'])
      const renameResult = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: renameHeadSha,
      })
      assert.equal(renameResult.status, 0, renameResult.stderr)
      assert.deepEqual(renameResult.outputs, {
        typecheck: 'true',
        build: 'true',
        docs: 'false',
        image: 'true',
        test_server: 'false',
        test_web: 'true',
        test_client: 'true',
      })

      // 4) Deletion in apps/server triggers test_server and image.
      runGit(originDir, ['reset', '--hard', baseSha])
      runGit(originDir, ['checkout', '-b', 'pr-delete'])
      runGit(originDir, ['rm', 'apps/server/src/old.ts'])
      runGit(originDir, ['commit', '-m', 'refactor(server): delete obsolete file'])
      const deleteHeadSha = runGit(originDir, ['rev-parse', 'HEAD'])

      runGit(originDir, ['checkout', 'dev'])
      runGit(originDir, ['merge', '--no-ff', '-m', 'Merge delete PR', 'pr-delete'])
      const deleteResult = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: deleteHeadSha,
      })
      assert.equal(deleteResult.status, 0, deleteResult.stderr)
      assert.deepEqual(deleteResult.outputs, {
        typecheck: 'true',
        build: 'true',
        docs: 'false',
        image: 'true',
        test_server: 'true',
        test_web: 'false',
        test_client: 'false',
      })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('fails open on shallow depth-1, non-merge checkout, PR_HEAD_SHA mismatch, empty diff, and non-dev base', () => {
    const work = mkdtempSync(path.join(tmpdir(), 'squirmy-git-failopen-'))
    const originDir = path.join(work, 'origin')
    const shallowDir = path.join(work, 'shallow')

    try {
      mkdirSync(originDir, { recursive: true })
      seedGitFixtureRepo(originDir)
      const baseSha = runGit(originDir, ['rev-parse', 'HEAD'])

      runGit(originDir, ['checkout', '-b', 'pr-docs'])
      writeFileSync(path.join(originDir, 'docs/only.md'), '# Only\n')
      runGit(originDir, ['add', 'docs/only.md'])
      runGit(originDir, ['commit', '-m', 'docs: only'])
      const docsHeadSha = runGit(originDir, ['rev-parse', 'HEAD'])

      // Non-merge checkout (HEAD^2 missing) must fail open.
      const nonMerge = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: docsHeadSha,
      })
      assert.equal(nonMerge.status, 0, nonMerge.stderr)
      assert.deepEqual(nonMerge.outputs, Object.fromEntries(OUTPUT_KEYS.map(k => [k, 'true'])))

      // Merge onto dev so HEAD is a real merge commit.
      runGit(originDir, ['checkout', 'dev'])
      runGit(originDir, ['merge', '--no-ff', '-m', 'Merge docs PR', 'pr-docs'])
      const mergeSha = runGit(originDir, ['rev-parse', 'HEAD'])

      // PR_HEAD_SHA mismatch must fail open.
      const mismatch = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: baseSha,
      })
      assert.equal(mismatch.status, 0, mismatch.stderr)
      assert.deepEqual(mismatch.outputs, Object.fromEntries(OUTPUT_KEYS.map(k => [k, 'true'])))

      // Main-target PR (BASE_REF=main) and push event must fail open inside the action too.
      for (const env of [
        { EVENT_NAME: 'pull_request', BASE_REF: 'main', PR_HEAD_SHA: docsHeadSha },
        { EVENT_NAME: 'push', BASE_REF: '', PR_HEAD_SHA: '' },
      ]) {
        const res = runActionScript(originDir, env)
        assert.equal(res.status, 0, res.stderr)
        assert.deepEqual(res.outputs, Object.fromEntries(OUTPUT_KEYS.map(k => [k, 'true'])))
      }

      // Shallow depth=1 clone (missing HEAD^1) must fail open.
      mkdirSync(shallowDir, { recursive: true })
      runGit(shallowDir, ['init'])
      runGit(shallowDir, ['remote', 'add', 'origin', `file://${originDir}`])
      runGit(shallowDir, ['fetch', '--no-tags', '--depth=1', 'origin', mergeSha])
      runGit(shallowDir, ['checkout', '--detach', 'FETCH_HEAD'])

      const shallow = runActionScript(shallowDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: docsHeadSha,
      })
      assert.equal(shallow.status, 0, shallow.stderr)
      assert.deepEqual(shallow.outputs, Object.fromEntries(OUTPUT_KEYS.map(k => [k, 'true'])))

      // Empty merge commit (0 changed paths) must fail open.
      runGit(originDir, ['reset', '--hard', baseSha])
      runGit(originDir, ['checkout', '-b', 'pr-empty'])
      runGit(originDir, ['commit', '--allow-empty', '-m', 'chore: empty'])
      const emptyHeadSha = runGit(originDir, ['rev-parse', 'HEAD'])
      runGit(originDir, ['checkout', 'dev'])
      runGit(originDir, ['merge', '--no-ff', '-m', 'Merge empty PR', 'pr-empty'])

      const emptyRes = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: emptyHeadSha,
      })
      assert.equal(emptyRes.status, 0, emptyRes.stderr)
      assert.deepEqual(emptyRes.outputs, Object.fromEntries(OUTPUT_KEYS.map(k => [k, 'true'])))

      // git diff failure (non-zero exit from git diff) must fail open cleanly.
      const mockBin = path.join(work, 'mock-bin')
      mkdirSync(mockBin, { recursive: true })
      const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
      const fakeGit = path.join(mockBin, 'git')
      writeFileSync(
        fakeGit,
        `#!/usr/bin/env bash
if [[ "$1" == "diff" ]]; then
  echo "fatal: simulated git diff failure" >&2
  exit 128
fi
exec "${realGit}" "$@"
`,
      )
      chmodSync(fakeGit, 0o755)
      const diffFailed = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: docsHeadSha,
        PATH: `${mockBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      })
      assert.equal(diffFailed.status, 0, diffFailed.stderr)
      assert.deepEqual(diffFailed.outputs, Object.fromEntries(OUTPUT_KEYS.map(k => [k, 'true'])))

      // Broken workspace manifest must fail non-zero and write no partial GITHUB_OUTPUT.
      writeFileSync(path.join(originDir, 'package.json'), '{not valid json')
      const brokenRes = runActionScript(originDir, {
        EVENT_NAME: 'pull_request',
        BASE_REF: 'dev',
        PR_HEAD_SHA: emptyHeadSha,
      })
      assert.notEqual(brokenRes.status, 0)
      assert.equal(brokenRes.outputText, '')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('propagates failure when GITHUB_OUTPUT is unwritable (directory path) in routed and fail-open modes', () => {
    const work = mkdtempSync(path.join(tmpdir(), 'squirmy-git-output-fail-'))
    const originDir = path.join(work, 'origin')
    const unwritableOutputDir = path.join(work, 'github-output-dir')
    const runnerTemp = path.join(work, 'runner-temp')

    try {
      mkdirSync(originDir, { recursive: true })
      mkdirSync(unwritableOutputDir, { recursive: true })
      mkdirSync(runnerTemp, { recursive: true })
      seedGitFixtureRepo(originDir)

      runGit(originDir, ['checkout', '-b', 'pr-docs'])
      writeFileSync(path.join(originDir, 'docs/unwritable.md'), '# Test\n')
      runGit(originDir, ['add', 'docs/unwritable.md'])
      runGit(originDir, ['commit', '-m', 'docs: unwritable output test'])
      const headSha = runGit(originDir, ['rev-parse', 'HEAD'])

      runGit(originDir, ['checkout', 'dev'])
      runGit(originDir, ['merge', '--no-ff', '-m', 'Merge docs PR', 'pr-docs'])

      const actionYaml = readFileSync(actionPath, 'utf8')
      const script = extractBlockScalar(actionYaml, /run:\s*\|\n/)

      for (const env of [
        { EVENT_NAME: 'pull_request', BASE_REF: 'dev', PR_HEAD_SHA: headSha },
        { EVENT_NAME: 'pull_request', BASE_REF: 'main', PR_HEAD_SHA: headSha },
      ]) {
        const res = spawnSync('bash', ['-c', script], {
          cwd: originDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_OUTPUT: unwritableOutputDir,
            RUNNER_TEMP: runnerTemp,
            ...env,
          },
        })
        assert.notEqual(
          res.status,
          0,
          `expected non-zero exit when GITHUB_OUTPUT is an unwritable directory (BASE_REF=${env.BASE_REF})`,
        )
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
