import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const BUILD_LINUX_SH = path.join(SCRIPT_DIR, 'build-linux.sh')

// Exact POSIX utilities invoked by build-linux.sh and the mock workers below.
// Exposing only these tools in an isolated bin directory prevents host-installed
// binaries such as /usr/bin/appimagetool or pigz from leaking into test runs.
const REQUIRED_SYSTEM_TOOLS = [
  'bash',
  'env',
  'dirname',
  'basename',
  'uname',
  'mkdir',
  'mktemp',
  'cp',
  'chmod',
  'rm',
  'sed',
  'sleep',
  'grep',
]

export function shouldRunPosixLinuxPackagingTests(platform = process.platform) {
  return platform !== 'win32'
}

const POSIX_TEST_OPTIONS = shouldRunPosixLinuxPackagingTests()
  ? {}
  : { skip: 'POSIX bash packaging tests are skipped on win32' }

function writeExecutable(filePath, content) {
  writeFileSync(filePath, content, 'utf8')
  chmodSync(filePath, 0o755)
}

function findExecutableOnPath(toolName, searchPath = process.env.PATH ?? '') {
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, toolName)
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // Continue searching remaining PATH entries.
    }
  }
  return null
}

function createFixture({ tarScript, nfpmScript, sedScript, hostPath = process.env.PATH ?? '' } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'build-linux-test-'))
  const binDir = path.join(root, 'bin')
  const runtimeDir = path.join(root, 'runtime')
  const outDir = path.join(root, 'out')
  const workTmp = path.join(root, 'tmp')
  const logFile = path.join(root, 'worker.log')
  const fakeTray = path.join(root, 'squirmy-tray')

  mkdirSync(binDir, { recursive: true })
  mkdirSync(runtimeDir, { recursive: true })
  mkdirSync(outDir, { recursive: true })
  mkdirSync(workTmp, { recursive: true })

  for (const tool of REQUIRED_SYSTEM_TOOLS) {
    if (tool === 'sed' && sedScript) continue
    const resolved = findExecutableOnPath(tool, hostPath)
    if (!resolved) {
      rmSync(root, { recursive: true, force: true })
      throw new Error(`Required POSIX tool "${tool}" was not found on PATH.`)
    }
    symlinkSync(resolved, path.join(binDir, tool))
  }

  writeExecutable(fakeTray, '#!/bin/sh\nexit 0\n')
  writeFileSync(path.join(runtimeDir, 'runtime-meta.json'), '{"version":"1.2.3"}\n', 'utf8')

  writeExecutable(
    path.join(binDir, 'tar'),
    tarScript ??
      `#!/usr/bin/env bash
set -euo pipefail
out=""
stage_dir=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -cf|-czf) out="$2"; shift 2 ;;
    -C) stage_dir="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [[ -d "$stage_dir" ]]; then
  echo "tar:ok" >> "$BUILD_LINUX_TEST_LOG"
else
  echo "tar:missing-stage" >> "$BUILD_LINUX_TEST_LOG"
  exit 2
fi
printf 'mock-tar' > "$out"
`,
  )

  writeExecutable(
    path.join(binDir, 'nfpm'),
    nfpmScript ??
      `#!/usr/bin/env bash
set -euo pipefail
cfg=""
pkg=""
target=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config) cfg="$2"; shift 2 ;;
    --packager) pkg="$2"; shift 2 ;;
    --target) target="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [[ -f "$cfg" ]] && grep -q 'version: 1.2.3' "$cfg"; then
  echo "$pkg:ok" >> "$BUILD_LINUX_TEST_LOG"
else
  echo "$pkg:missing-cfg" >> "$BUILD_LINUX_TEST_LOG"
  exit 2
fi
printf 'mock-%s' "$pkg" > "$target"
`,
  )

  if (sedScript) {
    writeExecutable(path.join(binDir, 'sed'), sedScript)
  }

  return {
    root,
    binDir,
    runtimeDir,
    outDir,
    workTmp,
    logFile,
    fakeTray,
    run() {
      const bashPath = path.join(binDir, 'bash')
      const res = spawnSync(
        bashPath,
        [
          BUILD_LINUX_SH,
          '--binary',
          fakeTray,
          '--runtime',
          runtimeDir,
          '--version',
          '1.2.3',
          '--arch',
          'x64',
          '--out',
          outDir,
        ],
        {
          env: {
            PATH: binDir,
            TMPDIR: workTmp,
            BUILD_LINUX_TEST_LOG: logFile,
          },
          encoding: 'utf8',
        },
      )
      if (res.error) {
        throw new Error(`Failed to spawn ${bashPath} for build-linux.sh: ${res.error.message}`, {
          cause: res.error,
        })
      }
      if (res.signal) {
        throw new Error(`build-linux.sh terminated unexpectedly by signal ${res.signal}`)
      }
      return res
    },
    readLogs() {
      if (!existsSync(logFile)) return []
      return readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

test('POSIX build-linux.sh test guard skips native win32 and enables Linux/macOS', () => {
  assert.equal(shouldRunPosixLinuxPackagingTests('win32'), false)
  assert.equal(shouldRunPosixLinuxPackagingTests('linux'), true)
  assert.equal(shouldRunPosixLinuxPackagingTests('darwin'), true)
})

test(
  'build-linux.sh builds tar.gz, deb, and rpm and cleans up WORK_DIR on success',
  POSIX_TEST_OPTIONS,
  () => {
    const fixture = createFixture()
    try {
      const res = fixture.run()
      assert.equal(res.status, 0, res.stderr)
      assert.ok(existsSync(path.join(fixture.outDir, 'Squirmy-Server-1.2.3-linux-x64.tar.gz')))
      assert.ok(existsSync(path.join(fixture.outDir, 'squirmy-server-1.2.3-linux-x64.deb')))
      assert.ok(existsSync(path.join(fixture.outDir, 'squirmy-server-1.2.3-linux-x64.rpm')))

      const logs = fixture.readLogs().sort()
      assert.deepEqual(logs, ['deb:ok', 'rpm:ok', 'tar:ok'])
      assert.deepEqual(readdirSync(fixture.workTmp), [])
    } finally {
      fixture.cleanup()
    }
  },
)

test(
  'build-linux.sh test PATH stays isolated from host-installed appimagetool',
  POSIX_TEST_OPTIONS,
  () => {
    const strayBin = mkdtempSync(path.join(tmpdir(), 'stray-appimagetool-'))
    let fixture
    try {
      writeExecutable(
        path.join(strayBin, 'appimagetool'),
        '#!/usr/bin/env bash\necho "stray appimagetool should not run" >&2\nexit 99\n',
      )
      const pollutedHostPath = `${strayBin}${path.delimiter}${process.env.PATH ?? ''}`
      fixture = createFixture({ hostPath: pollutedHostPath })

      const res = fixture.run()
      assert.equal(res.status, 0, res.stderr)
      assert.match(res.stdout, /appimagetool not found on PATH; skipping \.AppImage generation\./)
      assert.equal(existsSync(path.join(fixture.outDir, 'Squirmy-Server-1.2.3-linux-x64.AppImage')), false)
      assert.deepEqual(readdirSync(fixture.workTmp), [])
    } finally {
      fixture?.cleanup()
      rmSync(strayBin, { recursive: true, force: true })
    }
  },
)

test(
  'build-linux.sh waits for running nfpm workers when tar.gz fails first, keeping nfpm.yaml intact until cleanup',
  POSIX_TEST_OPTIONS,
  () => {
    const fixture = createFixture({
      tarScript: '#!/usr/bin/env bash\necho "simulated tar failure" >&2\nexit 1\n',
      nfpmScript: `#!/usr/bin/env bash
set -euo pipefail
cfg=""
pkg=""
target=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config) cfg="$2"; shift 2 ;;
    --packager) pkg="$2"; shift 2 ;;
    --target) target="$2"; shift 2 ;;
    *) shift ;;
  esac
done
sleep 0.25
if [[ -f "$cfg" ]] && grep -q 'version: 1.2.3' "$cfg"; then
  echo "$pkg:cfg-intact" >> "$BUILD_LINUX_TEST_LOG"
else
  echo "$pkg:cfg-missing" >> "$BUILD_LINUX_TEST_LOG"
  exit 3
fi
printf 'mock-%s' "$pkg" > "$target"
`,
    })
    try {
      const res = fixture.run()
      assert.notEqual(res.status, 0)
      assert.match(res.stderr, /Linux packaging failed for stage\(s\): tar\.gz\./)

      const logs = fixture.readLogs().sort()
      assert.deepEqual(logs, ['deb:cfg-intact', 'rpm:cfg-intact'])
      assert.deepEqual(readdirSync(fixture.workTmp), [])
    } finally {
      fixture.cleanup()
    }
  },
)

test(
  'build-linux.sh waits for all workers and reports every failing stage when a later worker fails',
  POSIX_TEST_OPTIONS,
  () => {
    const fixture = createFixture({
      tarScript: `#!/usr/bin/env bash
set -euo pipefail
out=""
stage_dir=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -cf|-czf) out="$2"; shift 2 ;;
    -C) stage_dir="$2"; shift 2 ;;
    *) shift ;;
  esac
done
sleep 0.2
if [[ -d "$stage_dir" ]]; then
  echo "tar:stage-intact" >> "$BUILD_LINUX_TEST_LOG"
else
  echo "tar:stage-missing" >> "$BUILD_LINUX_TEST_LOG"
  exit 2
fi
printf 'mock-tar' > "$out"
`,
      nfpmScript: `#!/usr/bin/env bash
set -euo pipefail
cfg=""
pkg=""
target=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config) cfg="$2"; shift 2 ;;
    --packager) pkg="$2"; shift 2 ;;
    --target) target="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [[ "$pkg" == "deb" ]]; then
  echo "deb:fail-fast" >> "$BUILD_LINUX_TEST_LOG"
  exit 1
fi
sleep 0.25
if [[ -f "$cfg" ]]; then
  echo "$pkg:cfg-intact" >> "$BUILD_LINUX_TEST_LOG"
else
  echo "$pkg:cfg-missing" >> "$BUILD_LINUX_TEST_LOG"
  exit 3
fi
echo "rpm:fail-late" >> "$BUILD_LINUX_TEST_LOG"
exit 1
`,
    })
    try {
      const res = fixture.run()
      assert.notEqual(res.status, 0)
      assert.match(res.stderr, /Linux packaging failed for stage\(s\): deb rpm\./)

      const logs = fixture.readLogs().sort()
      assert.deepEqual(logs, ['deb:fail-fast', 'rpm:cfg-intact', 'rpm:fail-late', 'tar:stage-intact'])
      assert.deepEqual(readdirSync(fixture.workTmp), [])
    } finally {
      fixture.cleanup()
    }
  },
)

test(
  'build-linux.sh fails cleanly before launching workers if nfpm.yaml preparation fails',
  POSIX_TEST_OPTIONS,
  () => {
    const fixture = createFixture({
      tarScript: `#!/usr/bin/env bash
echo "tar:should-not-start" >> "$BUILD_LINUX_TEST_LOG"
exit 0
`,
      sedScript: '#!/usr/bin/env bash\necho "simulated sed failure" >&2\nexit 1\n',
    })
    try {
      const res = fixture.run()
      assert.notEqual(res.status, 0)
      assert.match(res.stderr, /simulated sed failure/)
      assert.deepEqual(fixture.readLogs(), [])
      assert.deepEqual(readdirSync(fixture.workTmp), [])
    } finally {
      fixture.cleanup()
    }
  },
)
