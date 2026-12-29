import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ciWorkflowPath = path.join(repoRoot, '.github/workflows/ci.yml')
const desktopWorkflowPath = path.join(repoRoot, '.github/workflows/desktop.yml')

const STATUS_FUNCTIONS = new Set(['success', 'failure', 'cancelled', 'always'])

/** Extracts the raw YAML body for every top-level job defined under `jobs:`. */
function parseWorkflowJobs(workflowText) {
  const jobsStart = workflowText.search(/^jobs:\s*$/m)
  assert.notEqual(jobsStart, -1, 'expected top-level jobs: section')
  const jobsSection = workflowText.slice(jobsStart)
  const lines = jobsSection.split('\n').slice(1)

  const rawBlocks = new Map()
  let currentId = null
  let currentLines = []

  for (const line of lines) {
    if (/^[a-zA-Z0-9_-]+:/.test(line)) {
      break
    }
    const jobHeader = /^  ([a-zA-Z0-9_-]+):\s*$/.exec(line)
    if (jobHeader) {
      if (currentId !== null) rawBlocks.set(currentId, currentLines.join('\n'))
      currentId = jobHeader[1]
      currentLines = []
      continue
    }
    if (currentId !== null) {
      currentLines.push(line)
    }
  }
  if (currentId !== null) rawBlocks.set(currentId, currentLines.join('\n'))

  const jobs = new Map()
  for (const [id, block] of rawBlocks) {
    jobs.set(id, {
      id,
      block,
      needs: parseJobNeeds(block),
      ifExpr: parseJobIf(block),
      uses: parseScalarField(block, 'uses'),
      name: parseScalarField(block, 'name'),
    })
  }
  return jobs
}

function parseScalarField(block, key) {
  const match = new RegExp(`^    ${key}:\\s*(.+?)\\s*$`, 'm').exec(block)
  return match ? match[1] : null
}

function parseJobNeeds(block) {
  const lines = block.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const inlineList = /^    needs:\s*\[([^\]]*)\]\s*$/.exec(lines[i])
    if (inlineList) {
      return inlineList[1]
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    }
    const inlineScalar = /^    needs:\s*([a-zA-Z0-9_-]+)\s*$/.exec(lines[i])
    if (inlineScalar) {
      return [inlineScalar[1]]
    }
    if (/^    needs:\s*$/.test(lines[i])) {
      const items = []
      for (let j = i + 1; j < lines.length; j += 1) {
        const item = /^      -\s+([a-zA-Z0-9_-]+)\s*$/.exec(lines[j])
        if (item) {
          items.push(item[1])
          continue
        }
        if (lines[j].trim() === '' || /^\s*#/.test(lines[j])) continue
        break
      }
      return items
    }
  }
  return []
}

function parseJobIf(block) {
  const lines = block.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const folded = /^    if:\s*([>|][-+]?)\s*$/.exec(lines[i])
    if (folded) {
      const collected = []
      let baseIndent = null
      for (let j = i + 1; j < lines.length; j += 1) {
        const line = lines[j]
        if (line.trim() === '') {
          if (baseIndent !== null) collected.push('')
          continue
        }
        const indent = line.match(/^\s*/)[0].length
        if (baseIndent === null) {
          assert.ok(indent > 4, `expected indented block scalar for if: on line ${j}`)
          baseIndent = indent
        } else if (indent < baseIndent) {
          break
        }
        collected.push(line.slice(baseIndent).trim())
      }
      return collected.filter(Boolean).join(' ')
    }
    const single = /^    if:\s*(.+?)\s*$/.exec(lines[i])
    if (single) {
      return single[1]
    }
  }
  return null
}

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

/** Strips outer `${{ ... }}` wrapper if present. */
function unwrapExpression(expr) {
  const trimmed = expr.trim()
  if (trimmed.startsWith('${{') && trimmed.endsWith('}}')) {
    return trimmed.slice(3, -2).trim()
  }
  return trimmed
}

/** Tokenizes a GitHub Actions job `if:` expression. */
function tokenizeExpression(source) {
  const tokens = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (source.startsWith('&&', i) || source.startsWith('||', i) || source.startsWith('==', i) || source.startsWith('!=', i)) {
      tokens.push({ type: 'op', value: source.slice(i, i + 2) })
      i += 2
      continue
    }
    if (ch === '!' || ch === '(' || ch === ')') {
      tokens.push({ type: ch, value: ch })
      i += 1
      continue
    }
    if (ch === '\'') {
      let value = ''
      i += 1
      while (i < source.length) {
        if (source[i] === '\'') {
          if (source[i + 1] === '\'') {
            value += '\''
            i += 2
            continue
          }
          i += 1
          break
        }
        value += source[i]
        i += 1
      }
      tokens.push({ type: 'string', value })
      continue
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let end = i + 1
      while (end < source.length && /[a-zA-Z0-9_.-]/.test(source[end])) {
        end += 1
      }
      tokens.push({ type: 'ident', value: source.slice(i, end) })
      i = end
      continue
    }
    throw new Error(`Unexpected character "${ch}" in GitHub Actions expression: ${source}`)
  }
  return tokens
}

/**
 * Evaluates a GitHub Actions job `if:` expression faithfully, including
 * GitHub Actions' implicit `success()` wrapping when no status check function
 * (`success()`, `failure()`, `cancelled()`, `always()`) appears in `if:`.
 */
function evaluateJobIf(ifExpr, ctx) {
  const raw = ifExpr === null ? null : unwrapExpression(ifExpr)
  if (raw === null || raw === '') {
    return evalStatusFunction('success', ctx)
  }

  const tokens = tokenizeExpression(raw)
  let hasStatusCheck = false
  for (let i = 0; i < tokens.length - 2; i += 1) {
    if (
      tokens[i].type === 'ident' &&
      STATUS_FUNCTIONS.has(tokens[i].value) &&
      tokens[i + 1].type === '(' &&
      tokens[i + 2].type === ')'
    ) {
      hasStatusCheck = true
      break
    }
  }

  let pos = 0
  const peek = () => tokens[pos] ?? null
  const consume = (expectedType) => {
    const tok = tokens[pos]
    if (!tok || (expectedType && tok.type !== expectedType)) {
      throw new Error(`Expected ${expectedType ?? 'token'} at ${pos} in "${raw}", got ${JSON.stringify(tok)}`)
    }
    pos += 1
    return tok
  }

  function parseOr() {
    let left = parseAnd()
    while (peek()?.type === 'op' && peek().value === '||') {
      consume('op')
      const right = parseAnd()
      left = Boolean(left) || Boolean(right)
    }
    return left
  }

  function parseAnd() {
    let left = parseEquality()
    while (peek()?.type === 'op' && peek().value === '&&') {
      consume('op')
      const right = parseEquality()
      left = Boolean(left) && Boolean(right)
    }
    return left
  }

  function parseEquality() {
    let left = parseUnary()
    while (peek()?.type === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = consume('op').value
      const right = parseUnary()
      left = op === '==' ? left === right : left !== right
    }
    return left
  }

  function parseUnary() {
    if (peek()?.type === '!') {
      consume('!')
      return !parseUnary()
    }
    return parsePrimary()
  }

  function parsePrimary() {
    const tok = peek()
    assert.ok(tok, `Unexpected end of expression: "${raw}"`)
    if (tok.type === '(') {
      consume('(')
      const val = parseOr()
      consume(')')
      return val
    }
    if (tok.type === 'string') {
      consume('string')
      return tok.value
    }
    if (tok.type === 'ident') {
      consume('ident')
      if (peek()?.type === '(') {
        consume('(')
        consume(')')
        assert.ok(STATUS_FUNCTIONS.has(tok.value), `Unsupported function ${tok.value}() in "${raw}"`)
        return evalStatusFunction(tok.value, ctx)
      }
      if (tok.value === 'true') return true
      if (tok.value === 'false') return false
      return resolvePropertyPath(tok.value, ctx)
    }
    throw new Error(`Unexpected token ${JSON.stringify(tok)} in "${raw}"`)
  }

  const explicitValue = Boolean(parseOr())
  assert.equal(pos, tokens.length, `Unconsumed tokens at ${pos} in "${raw}": ${JSON.stringify(tokens.slice(pos))}`)

  if (!hasStatusCheck) {
    return evalStatusFunction('success', ctx) && explicitValue
  }
  return explicitValue
}

function evalStatusFunction(fnName, ctx) {
  if (fnName === 'always') return true
  if (fnName === 'cancelled') return Boolean(ctx.runCancelled)
  if (fnName === 'failure') {
    return ctx.ancestorResults.some(result => result === 'failure')
  }
  if (fnName === 'success') {
    if (ctx.runCancelled) return false
    return ctx.ancestorResults.every(result => result === 'success')
  }
  throw new Error(`Unknown status function: ${fnName}`)
}

function resolvePropertyPath(propPath, ctx) {
  const parts = propPath.split('.')
  if (parts[0] === 'github') {
    return ctx.github[parts[1]] ?? ''
  }
  if (parts[0] === 'needs') {
    const depId = parts[1]
    assert.ok(
      ctx.directNeeds.has(depId),
      `Expression references needs.${depId} which is not in direct needs [${[...ctx.directNeeds].join(', ')}]`,
    )
    const depState = ctx.needs[depId]
    assert.ok(depState, `Missing runtime state for dependency "${depId}"`)
    if (parts[2] === 'result' && parts.length === 3) {
      return depState.result
    }
    if (parts[2] === 'outputs' && parts.length === 4) {
      return depState.outputs?.[parts[3]] ?? ''
    }
  }
  throw new Error(`Unsupported property path: ${propPath}`)
}

/** Computes topological job order and transitive ancestors for every job in the workflow DAG. */
function buildDag(jobs) {
  const ancestors = new Map()
  const order = []
  const visiting = new Set()
  const visited = new Set()

  function visit(id) {
    if (visited.has(id)) return ancestors.get(id)
    assert.equal(visiting.has(id), false, `Cycle detected at job "${id}"`)
    visiting.add(id)
    const job = jobs.get(id)
    assert.ok(job, `Unknown job "${id}" referenced in needs`)
    const set = new Set()
    for (const dep of job.needs) {
      assert.ok(jobs.has(dep), `Job "${id}" needs unknown job "${dep}"`)
      set.add(dep)
      for (const anc of visit(dep)) set.add(anc)
    }
    visiting.delete(id)
    visited.add(id)
    ancestors.set(id, set)
    order.push(id)
    return set
  }

  for (const id of jobs.keys()) visit(id)
  return { order, ancestors }
}

/**
 * Simulates an entire workflow run over the actual parsed job DAG.
 *
 * `outcomes[jobId]` can override the simulated outcome ('success'|'failure'|'cancelled'|'skipped')
 * or provide a function `({ needs, runCancelled }) => ({ result, outputs })`.
 * Note: an explicit 'skipped' override simulates an unexpected/external skip even when `if:` would run.
 */
function simulateWorkflow(jobs, { github = {}, runCancelled = false, outcomes = {}, outputs = {} } = {}) {
  const { order, ancestors } = buildDag(jobs)
  const state = {}

  for (const id of order) {
    const job = jobs.get(id)
    const directNeeds = new Set(job.needs)
    const needs = {}
    for (const dep of job.needs) {
      needs[dep] = state[dep]
    }
    const ancestorResults = [...ancestors.get(id)].map(anc => state[anc].result)

    const shouldRun = evaluateJobIf(job.ifExpr, {
      github,
      runCancelled,
      directNeeds,
      needs,
      ancestorResults,
    })

    if (!shouldRun) {
      state[id] = { ran: false, result: 'skipped', outputs: {} }
      continue
    }

    const override = outcomes[id]
    if (typeof override === 'function') {
      const computed = override({ needs, runCancelled, github })
      state[id] = {
        ran: computed.result !== 'skipped',
        result: computed.result,
        outputs: computed.outputs ?? {},
      }
      continue
    }

    const result = override ?? 'success'
    state[id] = {
      ran: result !== 'skipped',
      result,
      outputs: result === 'success' ? (outputs[id] ?? {}) : {},
    }
  }

  return state
}

const ciWorkflow = readFileSync(ciWorkflowPath, 'utf8')
const desktopWorkflow = readFileSync(desktopWorkflowPath, 'utf8')
const ciJobs = parseWorkflowJobs(ciWorkflow)
const desktopJobs = parseWorkflowJobs(desktopWorkflow)

const testGateScript = extractBlockScalar(
  ciJobs.get('test').block,
  /- name: Require all expected test lanes to pass[\s\S]*?run:\s*\|\n/,
)

function runRealTestsGate({ needs, runCancelled, github }) {
  if (runCancelled) return { result: 'failure', outputs: {} }
  const routingExpected = github.event_name === 'pull_request' && github.base_ref === 'dev'
  const res = spawnSync('bash', ['-euo', 'pipefail', '-c', testGateScript], {
    encoding: 'utf8',
    env: {
      ...process.env,
      RESULTS: JSON.stringify(needs),
      ROUTING_EXPECTED: String(routingExpected),
    },
  })
  return { result: res.status === 0 ? 'success' : 'failure', outputs: {} }
}

function simulateCi({
  eventName = 'push',
  ref = 'refs/heads/main',
  baseRef = '',
  runCancelled = false,
  releaseVersion = '0.97.5',
  changesOutputs = {
    typecheck: 'true',
    build: 'true',
    docs: 'true',
    image: 'true',
    test_server: 'true',
    test_web: 'true',
    test_client: 'true',
  },
  outcomes = {},
} = {}) {
  return simulateWorkflow(ciJobs, {
    github: { event_name: eventName, ref, base_ref: baseRef },
    runCancelled,
    outputs: {
      changes: changesOutputs,
      release: { version: releaseVersion },
    },
    outcomes: {
      test: runRealTestsGate,
      ...outcomes,
    },
  })
}

function simulateDesktop({
  prebuiltArtifact = 'server-app-dist',
  shouldPublish = 'true',
  version = '0.97.5',
  runCancelled = false,
  outcomes = {},
} = {}) {
  return simulateWorkflow(desktopJobs, {
    github: { event_name: 'workflow_call', ref: 'refs/heads/main', base_ref: '' },
    runCancelled,
    outputs: {
      prepare: {
        version,
        tag: `v${version}`,
        should_publish: shouldPublish,
        checkout_ref: `v${version}`,
        prebuilt_app_artifact: prebuiltArtifact,
      },
    },
    outcomes,
  })
}

describe('GitHub Actions implicit success() simulator fidelity', () => {
  it('reproduces the #1029/#1037 bug: implicit success() skips jobs with a skipped transitive ancestor', () => {
    const buggyJobs = new Map([
      ['changes', { id: 'changes', needs: [], ifExpr: "github.event_name == 'pull_request' && github.base_ref == 'dev'" }],
      ['build', { id: 'build', needs: ['changes'], ifExpr: "${{ !cancelled() && (needs.changes.result != 'success' || needs.changes.outputs.build != 'false') }}" }],
      ['release', { id: 'release', needs: ['build'], ifExpr: "github.event_name == 'push' && github.ref == 'refs/heads/main'" }],
      ['docker', { id: 'docker', needs: ['release'], ifExpr: "needs.release.outputs.version != ''" }],
    ])

    const run = simulateWorkflow(buggyJobs, {
      github: { event_name: 'push', ref: 'refs/heads/main', base_ref: '' },
      outputs: { release: { version: '0.97.5' } },
    })

    assert.equal(run.changes.result, 'skipped')
    assert.equal(run.build.result, 'success')
    // Without an explicit status check, GitHub Actions prepends success() which sees skipped `changes`.
    assert.equal(run.release.result, 'skipped')
    assert.equal(run.docker.result, 'skipped')
  })

  it('reproduces the desktop.yml publish bug: omitted if: skips publish when build-app is skipped', () => {
    const buggyDesktop = new Map([
      ['prepare', { id: 'prepare', needs: [], ifExpr: null }],
      ['build-app', { id: 'build-app', needs: ['prepare'], ifExpr: "needs.prepare.outputs.prebuilt_app_artifact == ''" }],
      ['macos', { id: 'macos', needs: ['prepare', 'build-app'], ifExpr: "${{ !failure() && !cancelled() && needs.prepare.result == 'success' && (needs.build-app.result == 'success' || needs.build-app.result == 'skipped') }}" }],
      ['publish', { id: 'publish', needs: ['prepare', 'macos'], ifExpr: null }],
    ])

    const run = simulateWorkflow(buggyDesktop, {
      outputs: { prepare: { prebuilt_app_artifact: 'server-app-dist' } },
    })

    assert.equal(run.prepare.result, 'success')
    assert.equal(run['build-app'].result, 'skipped')
    assert.equal(run.macos.result, 'success')
    assert.equal(run.publish.result, 'skipped')
  })
})

describe('ci.yml actual workflow topology and event matrix', () => {
  const DOWNSTREAM_JOBS = ['docker', 'desktop-release', 'server', 'testflight']
  const RELEASE_PREREQS = ['lint', 'typecheck', 'build', 'docs', 'test', 'image']

  it('replays #1029 (52584749027) and #1037 (52610123137): push to main runs release and all 4 downstream publishers despite skipped changes', () => {
    const run = simulateCi({ eventName: 'push', ref: 'refs/heads/main', releaseVersion: '0.97.5' })

    assert.equal(run.changes.result, 'skipped')
    for (const jobId of RELEASE_PREREQS) {
      assert.equal(run[jobId].result, 'success', `expected ${jobId} to succeed`)
    }
    assert.equal(run.release.ran, true)
    assert.equal(run.release.result, 'success')
    for (const jobId of DOWNSTREAM_JOBS) {
      assert.equal(run[jobId].ran, true, `expected downstream job ${jobId} to run`)
      assert.equal(run[jobId].result, 'success', `expected downstream job ${jobId} to succeed`)
    }

    // End-to-end reusable desktop.yml handoff from ci.yml `server` job with prebuilt_app_artifact.
    const serverCall = ciJobs.get('server')
    assert.equal(serverCall.uses, './.github/workflows/desktop.yml')
    const prebuiltMatch = /prebuilt_app_artifact:\s*([a-zA-Z0-9_-]+)/.exec(serverCall.block)
    assert.equal(prebuiltMatch?.[1], 'server-app-dist')

    const desktopRun = simulateDesktop({ prebuiltArtifact: prebuiltMatch[1], version: '0.97.5' })
    assert.equal(desktopRun.prepare.result, 'success')
    assert.equal(desktopRun['build-app'].result, 'skipped')
    assert.equal(desktopRun.macos.result, 'success')
    assert.equal(desktopRun.windows.result, 'success')
    assert.equal(desktopRun.linux.result, 'success')
    assert.equal(desktopRun.publish.ran, true)
    assert.equal(desktopRun.publish.result, 'success')
  })

  it('skips all 4 downstream publishers when release succeeds with no new version', () => {
    const run = simulateCi({ eventName: 'push', ref: 'refs/heads/main', releaseVersion: '' })

    assert.equal(run.changes.result, 'skipped')
    assert.equal(run.release.ran, true)
    assert.equal(run.release.result, 'success')
    for (const jobId of DOWNSTREAM_JOBS) {
      assert.equal(run[jobId].ran, false, `${jobId} must not run when version is empty`)
      assert.equal(run[jobId].result, 'skipped')
    }
  })

  it('never runs release or downstream publishers on non-main, PR, or manual workflow_dispatch events', () => {
    const nonReleaseEvents = [
      { label: 'push to dev', eventName: 'push', ref: 'refs/heads/dev', baseRef: '' },
      { label: 'pull_request to dev (full)', eventName: 'pull_request', ref: 'refs/pull/1/merge', baseRef: 'dev' },
      {
        label: 'pull_request to dev (docs-only routed)',
        eventName: 'pull_request',
        ref: 'refs/pull/2/merge',
        baseRef: 'dev',
        changesOutputs: {
          typecheck: 'false',
          build: 'false',
          docs: 'true',
          image: 'false',
          test_server: 'false',
          test_web: 'false',
          test_client: 'false',
        },
      },
      { label: 'pull_request to main', eventName: 'pull_request', ref: 'refs/pull/3/merge', baseRef: 'main' },
      { label: 'workflow_dispatch on main', eventName: 'workflow_dispatch', ref: 'refs/heads/main', baseRef: '' },
      { label: 'workflow_dispatch on dev', eventName: 'workflow_dispatch', ref: 'refs/heads/dev', baseRef: '' },
    ]

    for (const scenario of nonReleaseEvents) {
      const run = simulateCi(scenario)
      assert.equal(run.release.ran, false, `${scenario.label}: release must not run`)
      assert.equal(run.release.result, 'skipped', `${scenario.label}: release must skip`)
      for (const jobId of DOWNSTREAM_JOBS) {
        assert.equal(run[jobId].ran, false, `${scenario.label}: ${jobId} must not run`)
        assert.equal(run[jobId].result, 'skipped', `${scenario.label}: ${jobId} must skip`)
      }
    }
  })

  it('fails closed on push to main if any direct release prerequisite fails, is cancelled, or is skipped', () => {
    for (const prereq of RELEASE_PREREQS) {
      for (const badResult of ['failure', 'cancelled', 'skipped']) {
        const run = simulateCi({
          eventName: 'push',
          ref: 'refs/heads/main',
          outcomes: { [prereq]: badResult },
        })
        assert.equal(run.release.ran, false, `release must skip when ${prereq}=${badResult}`)
        assert.equal(run.release.result, 'skipped', `release must skip when ${prereq}=${badResult}`)
        for (const jobId of DOWNSTREAM_JOBS) {
          assert.equal(run[jobId].ran, false, `${jobId} must skip when ${prereq}=${badResult}`)
          assert.equal(run[jobId].result, 'skipped')
        }
      }
    }
  })

  it('fails closed on push to main if any test lane fails, is cancelled, or is skipped', () => {
    for (const lane of ['test-server', 'test-web', 'test-client']) {
      for (const badResult of ['failure', 'cancelled', 'skipped']) {
        const run = simulateCi({
          eventName: 'push',
          ref: 'refs/heads/main',
          outcomes: { [lane]: badResult },
        })
        assert.equal(run.test.result, 'failure', `Tests gate must fail when ${lane}=${badResult}`)
        assert.equal(run.release.ran, false, `release must skip when ${lane}=${badResult}`)
        for (const jobId of DOWNSTREAM_JOBS) {
          assert.equal(run[jobId].ran, false, `${jobId} must skip when ${lane}=${badResult}`)
        }
      }
    }
  })

  it('fails closed on push to main if the run is cancelled or release itself fails/cancels/skips', () => {
    const cancelledRun = simulateCi({ eventName: 'push', ref: 'refs/heads/main', runCancelled: true })
    assert.equal(cancelledRun.release.ran, false)
    for (const jobId of DOWNSTREAM_JOBS) {
      assert.equal(cancelledRun[jobId].ran, false)
    }

    for (const badRelease of ['failure', 'cancelled', 'skipped']) {
      const run = simulateCi({
        eventName: 'push',
        ref: 'refs/heads/main',
        outcomes: { release: badRelease },
      })
      for (const jobId of DOWNSTREAM_JOBS) {
        assert.equal(run[jobId].ran, false, `${jobId} must skip when release=${badRelease}`)
        assert.equal(run[jobId].result, 'skipped')
      }
    }
  })

  it('fails closed on docker if image did not succeed even when release has a version', () => {
    for (const badImage of ['failure', 'cancelled', 'skipped']) {
      const dockerJob = ciJobs.get('docker')
      const canRun = evaluateJobIf(dockerJob.ifExpr, {
        github: { event_name: 'push', ref: 'refs/heads/main', base_ref: '' },
        runCancelled: false,
        directNeeds: new Set(dockerJob.needs),
        needs: {
          release: { result: 'success', outputs: { version: '0.97.5' } },
          image: { result: badImage, outputs: {} },
        },
        ancestorResults: ['skipped', 'success', badImage],
      })
      assert.equal(canRun, false, `docker must fail closed when image=${badImage}`)
    }
  })

  it('fails closed on push to main if changes unexpectedly fails or runs instead of skipping', () => {
    const fakeMainWithChanges = new Map(ciJobs)
    fakeMainWithChanges.set('changes', { ...ciJobs.get('changes'), ifExpr: null })

    for (const unexpectedResult of ['failure', 'success']) {
      const run = simulateWorkflow(fakeMainWithChanges, {
        github: { event_name: 'push', ref: 'refs/heads/main', base_ref: '' },
        outputs: {
          changes: {
            typecheck: 'true',
            build: 'true',
            docs: 'true',
            image: 'true',
            test_server: 'true',
            test_web: 'true',
            test_client: 'true',
          },
          release: { version: '0.97.5' },
        },
        outcomes: {
          changes: unexpectedResult,
          test: runRealTestsGate,
        },
      })
      assert.equal(run.test.result, 'failure', `Tests gate must fail when changes=${unexpectedResult} on main`)
      assert.equal(run.release.ran, false, `release must skip when changes=${unexpectedResult} on main`)
      for (const jobId of DOWNSTREAM_JOBS) {
        assert.equal(run[jobId].ran, false)
      }
    }
  })

  it('keeps sibling publishers independent when one downstream publisher fails', () => {
    const run = simulateCi({
      eventName: 'push',
      ref: 'refs/heads/main',
      releaseVersion: '0.97.5',
      outcomes: { docker: 'failure' },
    })
    assert.equal(run.docker.result, 'failure')
    assert.equal(run['desktop-release'].ran, true)
    assert.equal(run.server.ran, true)
    assert.equal(run.testflight.ran, true)
  })
})

describe('desktop.yml actual workflow topology and prebuilt/standalone matrix', () => {
  const PLATFORM_JOBS = ['macos', 'windows', 'linux']

  it('runs publish when build-app is deliberately skipped for prebuilt_app_artifact and all platforms succeed', () => {
    const run = simulateDesktop({ prebuiltArtifact: 'server-app-dist', shouldPublish: 'true' })

    assert.equal(run.prepare.result, 'success')
    assert.equal(run['build-app'].ran, false)
    assert.equal(run['build-app'].result, 'skipped')
    for (const platform of PLATFORM_JOBS) {
      assert.equal(run[platform].ran, true, `${platform} must run with prebuilt artifact`)
      assert.equal(run[platform].result, 'success')
    }
    assert.equal(run.publish.ran, true, 'publish must run despite skipped build-app')
    assert.equal(run.publish.result, 'success')
  })

  it('prevents publish from running after any platform failure, cancellation, or skip', () => {
    for (const prebuiltArtifact of ['server-app-dist', '']) {
      for (const platform of PLATFORM_JOBS) {
        for (const badResult of ['failure', 'cancelled', 'skipped']) {
          const run = simulateDesktop({
            prebuiltArtifact,
            outcomes: { [platform]: badResult },
          })
          assert.equal(
            run.publish.ran,
            false,
            `publish must NOT run when prebuilt="${prebuiltArtifact}" and ${platform}=${badResult}`,
          )
          assert.equal(run.publish.result, 'skipped')
        }
      }
    }
  })

  it('requires successful build-app when prebuilt_app_artifact is omitted (tag push / manual dispatch)', () => {
    const okRun = simulateDesktop({ prebuiltArtifact: '', shouldPublish: 'true' })
    assert.equal(okRun['build-app'].ran, true)
    assert.equal(okRun['build-app'].result, 'success')
    for (const platform of PLATFORM_JOBS) {
      assert.equal(okRun[platform].ran, true)
    }
    assert.equal(okRun.publish.ran, true)

    for (const badBuild of ['failure', 'cancelled', 'skipped']) {
      const badRun = simulateDesktop({
        prebuiltArtifact: '',
        outcomes: { 'build-app': badBuild },
      })
      for (const platform of PLATFORM_JOBS) {
        assert.equal(
          badRun[platform].ran,
          false,
          `${platform} must fail closed when prebuilt_app_artifact is empty and build-app=${badBuild}`,
        )
      }
      assert.equal(
        badRun.publish.ran,
        false,
        `publish must fail closed when prebuilt_app_artifact is empty and build-app=${badBuild}`,
      )
    }
  })

  it('fails closed in desktop.yml if prepare fails/cancels/skips or workflow is cancelled', () => {
    for (const badPrepare of ['failure', 'cancelled', 'skipped']) {
      const run = simulateDesktop({
        prebuiltArtifact: 'server-app-dist',
        outcomes: { prepare: badPrepare },
      })
      assert.equal(run['build-app'].ran, false)
      for (const platform of PLATFORM_JOBS) {
        assert.equal(run[platform].ran, false)
      }
      assert.equal(run.publish.ran, false)
    }

    const cancelledRun = simulateDesktop({ prebuiltArtifact: 'server-app-dist', runCancelled: true })
    for (const platform of PLATFORM_JOBS) {
      assert.equal(cancelledRun[platform].ran, false)
    }
    assert.equal(cancelledRun.publish.ran, false)
  })

  it('preserves environments, permissions, and step conditions in ci.yml and desktop.yml', () => {
    // ci.yml test-client wires this regression suite in CI.
    assert.match(ciJobs.get('test-client').block, /scripts\/ci-release-gates\.test\.mjs/)

    // ci.yml release & downstream jobs preserve names, environments, permissions, and reusable inputs.
    assert.equal(ciJobs.get('release').name, 'Release')
    assert.deepEqual(ciJobs.get('release').needs, ['lint', 'typecheck', 'build', 'docs', 'test', 'image'])
    assert.equal(ciJobs.get('docker').name, 'Docker')
    assert.deepEqual(ciJobs.get('docker').needs, ['release', 'image'])
    assert.match(ciJobs.get('desktop-release').block, /environment:\n\s+name: desktop-release/)
    assert.match(ciJobs.get('testflight').block, /environment: testflight/)
    const serverBlock = ciJobs.get('server').block
    assert.match(serverBlock, /uses: \.\/\.github\/workflows\/desktop\.yml/)
    assert.match(serverBlock, /version: \$\{\{ needs\.release\.outputs\.version \}\}/)
    assert.match(serverBlock, /publish_release: true/)
    assert.match(serverBlock, /prebuilt_app_artifact: server-app-dist/)
    assert.match(serverBlock, /secrets: inherit/)

    // desktop.yml publish preserves environment, permissions, and should_publish step gate.
    const publishBlock = desktopJobs.get('publish').block
    assert.equal(desktopJobs.get('publish').name, 'Publish')
    assert.deepEqual(desktopJobs.get('publish').needs, ['prepare', 'macos', 'windows', 'linux'])
    assert.match(publishBlock, /environment:\n\s+name: desktop-release/)
    assert.match(publishBlock, /permissions:\n\s+contents: write/)
    assert.match(
      publishBlock,
      /- name: Publish assets to GitHub Release\n\s+if: needs\.prepare\.outputs\.should_publish == 'true'/,
    )

    // desktop.yml platform jobs preserve environment and artifact fallback behavior.
    for (const platform of PLATFORM_JOBS) {
      const block = desktopJobs.get(platform).block
      assert.deepEqual(desktopJobs.get(platform).needs, ['prepare', 'build-app'])
      assert.match(block, /environment:\n\s+name: desktop-release/)
      assert.match(block, /name: \$\{\{ needs\.prepare\.outputs\.prebuilt_app_artifact \|\| 'server-app-dist' \}\}/)
    }
  })
})
