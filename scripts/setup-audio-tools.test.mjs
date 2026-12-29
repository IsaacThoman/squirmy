import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scriptPath = path.join(repoRoot, '.github/scripts/setup-audio-tools.sh')
const workflowPath = path.join(repoRoot, '.github/workflows/ci.yml')

function writeExecutable(filePath, content) {
  writeFileSync(filePath, content)
  chmodSync(filePath, 0o755)
}

/**
 * Builds an isolated mock bin directory for running setup-audio-tools.sh without touching
 * system apt/dpkg. Mock `ffmpeg` emits 1,500 lines (>100 KiB pipe buffer) so any early
 * pipe close (`| head -1`) reliably triggers SIGPIPE (141) under `set -o pipefail`.
 */
function createMockEnv(scenario = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-audio-setup-test-'))
  const binDir = path.join(dir, 'bin')
  const cacheDir = path.join(dir, 'cache')
  const stateDir = path.join(dir, 'state')
  const logFile = path.join(stateDir, 'calls.log')
  const installedMarker = path.join(stateDir, 'apt-installed')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(cacheDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })

  // Mock sudo strips leading VAR=VAL env assignments and executes the target command.
  // Optional `failRm` fails `rm` calls on cacheDir to test reset_cache_dir error propagation.
  writeExecutable(path.join(binDir, 'sudo'), `#!/usr/bin/env bash
set -euo pipefail
while [[ $# -gt 0 && "$1" == *=* ]]; do
  export "$1"
  shift
done
if [[ "${scenario.failRm ? '1' : '0'}" == "1" && "$1" == "rm" ]]; then
  printf 'sudo-rm-failed %s\n' "$*" >> "${logFile}"
  echo "rm: permission denied" >&2
  exit 1
fi
exec "$@"
`)

  // Mock timeout strips flags and duration, then executes the command directly.
  writeExecutable(path.join(binDir, 'timeout'), `#!/usr/bin/env bash
set -euo pipefail
while [[ $# -gt 0 && "$1" == -* ]]; do
  shift
done
shift # duration
exec "$@"
`)

  writeExecutable(path.join(binDir, 'dpkg'), `#!/usr/bin/env bash
set -euo pipefail
printf 'dpkg %s\n' "$*" >> "${logFile}"
if [[ "${scenario.dpkgFail ? '1' : '0'}" == "1" ]]; then
  exit 1
fi
exit 0
`)

  writeExecutable(path.join(binDir, 'apt-get'), `#!/usr/bin/env bash
set -euo pipefail
printf 'apt-get DEBIAN_FRONTEND=%s %s\n' "\${DEBIAN_FRONTEND:-}" "$*" >> "${logFile}"
archives=""
for arg in "$@"; do
  if [[ "$arg" == Dir::Cache::Archives=* ]]; then
    archives="\${arg#Dir::Cache::Archives=}"
  fi
done

if [[ " $* " == *" --download-only "* ]]; then
  count_file="${stateDir}/download-attempts"
  attempt=0
  if [[ -f "$count_file" ]]; then
    attempt=$(cat "$count_file")
  fi
  attempt=$((attempt + 1))
  printf '%s' "$attempt" > "$count_file"

  if [[ -n "$archives" ]]; then
    test -d "$archives/partial"
    touch "$archives/lock"
    printf 'partial-%s' "$attempt" > "$archives/partial/pkg-mirror-\${attempt}.deb"
    printf 'deb-%s' "$attempt" > "$archives/ffmpeg_6.1-mirror\${attempt}.deb"
    printf 'deb-%s' "$attempt" > "$archives/libchromaprint_1.5-mirror\${attempt}.deb"
  fi

  fail_before=${scenario.failDownloadAttempts ?? 0}
  if (( attempt <= fail_before )); then
    exit 124
  fi
fi

if [[ " $* " == *" --no-download "* ]]; then
  if [[ "${scenario.requireNonInteractiveInstall ? '1' : '0'}" == "1" && "\${DEBIAN_FRONTEND:-}" != "noninteractive" ]]; then
    echo "DEBIAN_FRONTEND was not noninteractive" >&2
    exit 99
  fi
  if [[ "${scenario.requireFixBroken ? '1' : '0'}" == "1" && " $* " != *" --fix-broken "* ]]; then
    echo "missing --fix-broken on recovery install" >&2
    exit 98
  fi
  touch "${installedMarker}"
fi
exit 0
`)

  // Emit >100 KiB of output to overflow OS pipe buffers if piped to `head -1`.
  // Supports failing before apt install (`ffmpegFailBeforeInstall`) or persistently (`ffmpegExitCode`).
  writeExecutable(path.join(binDir, 'ffmpeg'), `#!/usr/bin/env bash
set -euo pipefail
printf 'ffmpeg %s\n' "$*" >> "${logFile}"
if [[ "${scenario.ffmpegAlwaysFail ? '1' : '0'}" == "1" ]]; then
  exit ${scenario.ffmpegExitCode ?? 127}
fi
if [[ "${scenario.ffmpegFailUntilAptInstall ? '1' : '0'}" == "1" && ! -f "${installedMarker}" ]]; then
  exit ${scenario.ffmpegExitCode ?? 127}
fi
echo "ffmpeg version 6.1.1-3ubuntu5 mock"
for i in $(seq 1 1500); do
  printf 'configuration: --enable-mock-feature-%04d --padding=0123456789abcdef0123456789abcdef\n' "$i"
done
`)

  writeExecutable(path.join(binDir, 'fpcalc'), `#!/usr/bin/env bash
set -euo pipefail
printf 'fpcalc %s\n' "$*" >> "${logFile}"
if [[ "${scenario.fpcalcAlwaysFail ? '1' : '0'}" == "1" ]]; then
  exit ${scenario.fpcalcExitCode ?? 127}
fi
if [[ "${scenario.fpcalcFailUntilAptInstall ? '1' : '0'}" == "1" && ! -f "${installedMarker}" ]]; then
  exit ${scenario.fpcalcExitCode ?? 127}
fi
echo "fpcalc version 1.5.1"
`)

  return { dir, binDir, cacheDir, stateDir, logFile }
}

function runSetup(envSetup) {
  return spawnSync('bash', [scriptPath], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${envSetup.binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      AUDIO_TOOLS_CACHE_DIR: envSetup.cacheDir,
    },
  })
}

describe('setup-audio-tools.sh', () => {
  it('installs cached debs offline without SIGPIPE on multi-line ffmpeg output', () => {
    const mock = createMockEnv()
    try {
      writeFileSync(path.join(mock.cacheDir, 'ffmpeg_6.1.deb'), 'cached')
      writeFileSync(path.join(mock.cacheDir, 'libchromaprint_1.5.deb'), 'cached')

      const result = runSetup(mock)
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.match(result.stdout, /ffmpeg version 6\.1\.1-3ubuntu5 mock/)
      assert.match(result.stdout, /fpcalc version 1\.5\.1/)
      assert.doesNotMatch(result.stdout, /::warning::/)

      const calls = readFileSync(mock.logFile, 'utf8')
      assert.match(calls, /^dpkg -i /m)
      assert.doesNotMatch(calls, /^apt-get /m)
      assert.deepEqual(readdirSync(mock.cacheDir).sort(), ['ffmpeg_6.1.deb', 'libchromaprint_1.5.deb'])
    } finally {
      rmSync(mock.dir, { recursive: true, force: true })
    }
  })

  it('falls back to fresh apt install when cached dpkg -i succeeds but ffmpeg exits 127 while fpcalc exits 0', () => {
    const mock = createMockEnv({
      ffmpegFailUntilAptInstall: true,
      ffmpegExitCode: 127,
      requireNonInteractiveInstall: true,
      requireFixBroken: true,
    })
    try {
      writeFileSync(path.join(mock.cacheDir, 'incomplete_1.0.deb'), 'partial-cache')

      const result = runSetup(mock)
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.match(result.stdout, /Cached audio-tool packages failed to install/)
      assert.match(result.stdout, /ffmpeg version 6\.1\.1-3ubuntu5 mock/)
      assert.match(result.stdout, /fpcalc version 1\.5\.1/)

      const calls = readFileSync(mock.logFile, 'utf8')
      assert.match(calls, /^dpkg -i /m)
      assert.match(calls, /^apt-get /m)
      assert.deepEqual(readdirSync(mock.cacheDir).sort(), ['ffmpeg_6.1-mirror1.deb', 'libchromaprint_1.5-mirror1.deb'])
    } finally {
      rmSync(mock.dir, { recursive: true, force: true })
    }
  })

  it('fails closed when ffmpeg remains broken after fresh apt fallback', () => {
    const mock = createMockEnv({
      ffmpegAlwaysFail: true,
      ffmpegExitCode: 127,
    })
    try {
      writeFileSync(path.join(mock.cacheDir, 'incomplete_1.0.deb'), 'partial-cache')

      const result = runSetup(mock)
      assert.equal(result.status, 127, `expected exit 127, got ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)

      const calls = readFileSync(mock.logFile, 'utf8')
      assert.match(calls, /^dpkg -i /m)
      assert.match(calls, /^apt-get /m)
    } finally {
      rmSync(mock.dir, { recursive: true, force: true })
    }
  })

  it('fails closed when fpcalc remains broken after fresh apt fallback', () => {
    const mock = createMockEnv({
      fpcalcAlwaysFail: true,
      fpcalcExitCode: 127,
    })
    try {
      writeFileSync(path.join(mock.cacheDir, 'incomplete_1.0.deb'), 'partial-cache')

      const result = runSetup(mock)
      assert.equal(result.status, 127, `expected exit 127, got ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)

      const calls = readFileSync(mock.logFile, 'utf8')
      assert.match(calls, /^dpkg -i /m)
      assert.match(calls, /^apt-get /m)
    } finally {
      rmSync(mock.dir, { recursive: true, force: true })
    }
  })

  it('fails closed and never runs apt-get over stale packages when reset_cache_dir fails', () => {
    const mock = createMockEnv({
      failRm: true,
    })
    try {
      const result = runSetup(mock)
      assert.notEqual(result.status, 0, 'expected non-zero exit when reset_cache_dir cannot clear stale packages')

      const calls = readFileSync(mock.logFile, 'utf8')
      assert.match(calls, /^sudo-rm-failed /m)
      assert.doesNotMatch(calls, /^apt-get /m)
    } finally {
      rmSync(mock.dir, { recursive: true, force: true })
    }
  })

  it('clears stale cache and recovers with --fix-broken when cached dpkg install fails', () => {
    const mock = createMockEnv({
      dpkgFail: true,
      requireNonInteractiveInstall: true,
      requireFixBroken: true,
    })
    try {
      writeFileSync(path.join(mock.cacheDir, 'stale_1.0.deb'), 'broken')

      const result = runSetup(mock)
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.match(result.stdout, /Cached audio-tool packages failed to install/)
      assert.match(result.stdout, /ffmpeg version 6\.1\.1-3ubuntu5 mock/)

      const remaining = readdirSync(mock.cacheDir).sort()
      assert.deepEqual(remaining, ['ffmpeg_6.1-mirror1.deb', 'libchromaprint_1.5-mirror1.deb'])
    } finally {
      rmSync(mock.dir, { recursive: true, force: true })
    }
  })

  it('clears partial/stale debs between mirror failovers so cached archives never mix versions', () => {
    const mock = createMockEnv({
      failDownloadAttempts: 2,
      requireNonInteractiveInstall: true,
    })
    try {
      const result = runSetup(mock)
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.match(result.stdout, /Retrying with the runner apt sources/)
      assert.match(result.stdout, /Retrying with the Azure Ubuntu mirror/)
      assert.match(result.stdout, /Downloaded the audio tools from the Azure Ubuntu mirror/)
      assert.match(result.stdout, /ffmpeg version 6\.1\.1-3ubuntu5 mock/)
      assert.match(result.stdout, /fpcalc version 1\.5\.1/)

      // Only mirror 3's archives remain; mirror 1 & 2 files, lock, and partial/ are gone.
      const remaining = readdirSync(mock.cacheDir).sort()
      assert.deepEqual(remaining, ['ffmpeg_6.1-mirror3.deb', 'libchromaprint_1.5-mirror3.deb'])
    } finally {
      rmSync(mock.dir, { recursive: true, force: true })
    }
  })

  it('keeps workflow Wait for audio tools budget above worst-case failed dpkg, 3-mirror network, unpack, and logs', () => {
    const script = readFileSync(scriptPath, 'utf8')
    const workflow = readFileSync(workflowPath, 'utf8')

    const timeoutsMatch = /sudo timeout --kill-after=(\d+)s (\d+)s apt-get[^\n]*update\s*&&\s*\n\s*sudo timeout --kill-after=(\d+)s (\d+)s apt-get[\s\S]*?--download-only/.exec(script)
    assert.ok(timeoutsMatch, 'expected bounded apt-get update and download timeouts')

    const worstCaseThreeMirrorsSec = 3 * (
      Number(timeoutsMatch[1]) + Number(timeoutsMatch[2]) +
      Number(timeoutsMatch[3]) + Number(timeoutsMatch[4])
    )
    // Reserve >=90s beyond the 3-mirror network ceiling (435s; >=510s floor) for failed
    // cached dpkg, final dpkg unpack/configure, verification, and log printing without
    // relying on setup-node overlap duration.
    const requiredMinPollSec = Math.max(510, worstCaseThreeMirrorsSec + 90)

    const waitSeqMatch = /Wait for audio tools[\s\S]*?timeout-minutes:\s*(\d+)[\s\S]*?seq\s+(\d+)/.exec(workflow)
    assert.ok(waitSeqMatch, 'expected Wait for audio tools step with timeout-minutes and seq')
    const stepTimeoutSec = Number(waitSeqMatch[1]) * 60
    const pollLimitSec = Number(waitSeqMatch[2])

    assert.ok(
      pollLimitSec >= requiredMinPollSec,
      `Wait poll limit (${pollLimitSec}s) must be >= ${requiredMinPollSec}s (3-mirror ${worstCaseThreeMirrorsSec}s + 90s failed-dpkg/unpack/log margin)`,
    )
    assert.ok(
      stepTimeoutSec >= pollLimitSec + 30,
      `Step timeout (${stepTimeoutSec}s) must exceed poll limit (${pollLimitSec}s) by >=30s so logs print before cutoff`,
    )
  })
})
