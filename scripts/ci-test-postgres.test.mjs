import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workflow = readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8')
const isWindows = process.platform === 'win32'

function extractJob(jobId) {
  const lines = workflow.split(/\r?\n/)
  const start = lines.findIndex(line => line === `  ${jobId}:`)
  assert.notEqual(start, -1, `missing job ${jobId}`)
  const end = lines.findIndex((line, i) => i > start && /^  [a-zA-Z0-9_-]+:\s*$/.test(line))
  return lines.slice(start, end === -1 ? lines.length : end).join('\n')
}

function extractSteps(jobBlock) {
  const lines = jobBlock.split(/\r?\n/)
  const steps = []
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^      - name:\s*(.+)$/.exec(lines[i])
    if (!m) continue
    const step = { name: m[1].trim(), if: null, timeoutMinutes: null, run: null }
    while (i + 1 < lines.length && !/^      - name:\s*/.test(lines[i + 1])) {
      i += 1
      step.if ??= /^        if:\s*(.+)$/.exec(lines[i])?.[1].trim() ?? null
      const tm = /^        timeout-minutes:\s*(\d+)\s*$/.exec(lines[i])
      if (tm) step.timeoutMinutes = Number(tm[1])
      if (/^        run:\s*\|$/.test(lines[i])) {
        const body = []
        while (i + 1 < lines.length && (lines[i + 1] === '' || lines[i + 1].startsWith('          '))) {
          i += 1
          body.push(lines[i] === '' ? '' : lines[i].slice(10))
        }
        step.run = `${body.join('\n')}\n`
      } else {
        step.run ??= /^        run:\s+(.+)$/.exec(lines[i])?.[1].trim() ?? null
      }
    }
    steps.push(step)
  }
  return steps
}

const testServerBlock = extractJob('test-server')
const steps = extractSteps(testServerBlock)
const stepByName = name => {
  const step = steps.find(s => s.name === name)
  assert.ok(step?.run, `missing run step "${name}"`)
  return step
}
const prefetchStep = stepByName('Prefetch Postgres image')
const startStep = stepByName('Start disposable Postgres')
const cleanupStep = stepByName('Clean up disposable Postgres')

function createMockEnv(opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-pg-prefetch-'))
  const [binDir, runnerTemp] = [path.join(dir, 'bin'), path.join(dir, 'tmp')]
  const [callsLog, containerFlag] = [path.join(dir, 'calls.log'), path.join(dir, 'container')]
  mkdirSync(binDir, { recursive: true })
  mkdirSync(runnerTemp, { recursive: true })

  const put = (name, body) => {
    const target = path.join(binDir, name)
    writeFileSync(target, `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(target, 0o755)
  }
  put('sleep', '[[ "${1:-}" == "1" ]] && /bin/sleep 0.01\nexit 0')
  put('timeout', 'while [[ $# -gt 0 && "$1" == -* ]]; do shift; done\nshift\nexec "$@"')
  if (opts.readyAttempts) {
    put('seq', `n="\${1:-1}"; [[ "$n" == "120" ]] && n=${opts.readyAttempts}; for ((i=1; i<=n; i++)); do echo "$i"; done`)
  }
  put('docker', `set -euo pipefail
printf 'docker %s\\n' "$*" >> "${callsLog}"
case "\${1:-}" in
  pull)
    n=$(($(cat "${dir}/pulls" 2>/dev/null || echo 0) + 1)); printf '%s' "$n" > "${dir}/pulls"
    (( n <= ${opts.failPulls ?? 0} )) && { echo "transient pull failure $n" >&2; exit ${opts.pullExit ?? 1}; }
    echo "docker.io/library/postgres:17" ;;
  run) touch "${containerFlag}"; echo "mock-cid" ;;
  inspect)
    [[ -f "${containerFlag}" ]] || exit 1
    n=$(($(cat "${dir}/inspects" 2>/dev/null || echo 0) + 1)); printf '%s' "$n" > "${dir}/inspects"
    if (( ${opts.dieOnInspect ?? 0} > 0 && n >= ${opts.dieOnInspect ?? 0} )); then echo "exited"; else echo "${opts.state ?? 'running'}"; fi ;;
  logs) echo "mock-pg-log-line" ;;
  rm) rm -f "${containerFlag}" ;;
esac`)
  put('psql', opts.printThenFail
    ? 'echo 1; echo "psql failed after output" >&2; exit 2'
    : `set -euo pipefail
n=$(($(cat "${dir}/psqls" 2>/dev/null || echo 0) + 1)); printf '%s' "$n" > "${dir}/psqls"
(( n <= ${opts.failPsql ?? 0} )) && { echo "connection refused" >&2; exit 2; }
printf '%s\\n' '${opts.psqlOut ?? '1'}'`)

  const env = {
    ...process.env, PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    DOCKER_HOST: 'unix:///nonexistent/squirmy-mock.sock', RUNNER_TEMP: runnerTemp,
    PG_CONTAINER_NAME: 'squirmy-ci-pg-mock-1',
    SQUIRMY_TEST_DATABASE_URL: 'postgres://postgres:squirmy@127.0.0.1:5432/postgres',
  }
  return { dir, callsLog, containerFlag, run: script => spawnSync('bash', ['-c', script], { encoding: 'utf8', env }) }
}

describe('ci.yml test-server Postgres prefetch', () => {
  it('preserves workflow ordering, parity, loopback binding, tuning flags, and gate contracts', () => {
    assert.doesNotMatch(testServerBlock, /^\s+services:/m)
    const shards = /^\s+shard:\s*\[([^\]]+)\]/m.exec(testServerBlock)?.[1].split(',').map(s => Number(s.trim()))
    assert.ok(shards && shards.length >= 2)
    const n = shards.length
    const names = steps.map(s => s.name)
    const testName = `Test server shard \${{ matrix.shard }}/${n}`

    assert.match(testServerBlock, new RegExp(`^    name: Tests \\(server \\$\\{\\{ matrix\\.shard \\}\\}\\/${n}\\)$`, 'm'))
    assert.match(testServerBlock, /SQUIRMY_TEST_DATABASE_URL:\s*postgres:\/\/postgres:squirmy@127\.0\.0\.1:5432\/postgres/)
    assert.equal(names.indexOf('Prefetch Postgres image'), 0)
    assert.ok(names.indexOf('Wait for audio tools') < names.indexOf('Start disposable Postgres'))
    assert.ok(names.indexOf('Start disposable Postgres') < names.indexOf(testName))
    assert.equal(names.indexOf('Clean up disposable Postgres'), names.length - 1)
    assert.equal(cleanupStep.if, 'always()')
    assert.equal(stepByName(testName).run, `node scripts/ci-test-lanes.mjs server --shard \${{ matrix.shard }}/${n}`)
    assert.ok(startStep.timeoutMinutes >= 7)

    for (const token of [
      '--pull=never', '-p 127.0.0.1:5432:5432',
      '--tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,size=2g',
      '-e POSTGRES_USER=postgres', '-e POSTGRES_DB=postgres', '-e POSTGRES_PASSWORD=squirmy',
      '-c fsync=off', '-c synchronous_commit=off', '-c full_page_writes=off',
      '-c checkpoint_timeout=1h', '-c work_mem=32MB',
    ]) assert.ok(startStep.run.includes(token), `Start step missing ${token}`)
    assert.doesNotMatch(prefetchStep.run, /docker image inspect/)
    assert.doesNotMatch(startStep.run, /\bpg_isready\b|PG_PORT/)
    assert.match(startStep.run, /current_database\(\) = 'postgres'.*BETWEEN 170000 AND 179999/)
    for (const lane of ['test-server', 'test-web', 'test-client']) {
      assert.match(extractJob('test'), new RegExp(`^\\s+- ${lane}$`, 'm'))
    }
  })

  it('recovers from transient pull and TCP startup retries, logs concisely, and cleans up', { skip: isWindows }, () => {
    const mock = createMockEnv({ failPulls: 2, failPsql: 2 })
    try {
      assert.equal(mock.run(prefetchStep.run).status, 0)
      const res = mock.run(startStep.run)
      assert.equal(res.status, 0, res.stderr || res.stdout)
      assert.match(res.stdout.trim(), /^Disposable Postgres ready \(squirmy-ci-pg-mock-1, \d+s\)\.$/)
      const calls = readFileSync(mock.callsLog, 'utf8')
      assert.equal((calls.match(/^docker pull --quiet postgres:17$/gm) ?? []).length, 3)
      assert.match(calls, /^docker run -d --pull=never --name squirmy-ci-pg-mock-1 -p 127\.0\.0\.1:5432:5432/m)
      assert.equal(existsSync(mock.containerFlag), true)
      assert.equal(mock.run(cleanupStep.run).status, 0)
      assert.equal(existsSync(mock.containerFlag), false)
    } finally { rmSync(mock.dir, { recursive: true, force: true }) }
  })

  it('fails closed fast on pull error, wrong SQL result, partial output with nonzero exit, or dead container', { skip: isWindows }, () => {
    for (const [opts, expectedStatus, pattern] of [
      [{ failPulls: 5, pullExit: 22 }, 22, /postgres:17 prefetch failed \(status=22\)[\s\S]*transient pull failure 3/],
      [{ psqlOut: '' }, null, /unexpected result \(empty\)[\s\S]*mock-pg-log-line/],
      [{ printThenFail: true, readyAttempts: 3 }, null, /after 120 attempts[\s\S]*psql failed after output[\s\S]*mock-pg-log-line/],
      [{ printThenFail: true, dieOnInspect: 2 }, null, /stopped \(state=exited\)[\s\S]*mock-pg-log-line/],
    ]) {
      const mock = createMockEnv(opts)
      try {
        assert.equal(mock.run(prefetchStep.run).status, 0)
        const res = mock.run(startStep.run)
        if (expectedStatus !== null) assert.equal(res.status, expectedStatus)
        else assert.notEqual(res.status, 0)
        assert.match(res.stdout, pattern)
      } finally { rmSync(mock.dir, { recursive: true, force: true }) }
    }
  })
})
