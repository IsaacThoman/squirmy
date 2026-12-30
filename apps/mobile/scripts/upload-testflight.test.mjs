import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../..');
const SCRIPT_PATH = path.join(SCRIPT_DIR, 'upload-testflight.sh');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/ci.yml');
const SETUP_NODE_ACTION_PATH = path.join(REPO_ROOT, '.github/actions/setup-node/action.yml');

const REQUIRED_POSIX_TOOLS = [
  'awk',
  'base64',
  'bash',
  'cat',
  'du',
  'find',
  'grep',
  'mkdir',
  'mktemp',
  'rm',
  'sort',
  'tee',
  'touch',
];

const tempDirs = [];

function canRunPosixShellTests(platform = process.platform) {
  return platform !== 'win32';
}

function makeTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-tf-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function writeExecutable(filePath, content) {
  writeFileSync(filePath, content, { encoding: 'utf8' });
  chmodSync(filePath, 0o755);
}

function findHostTool(name) {
  const searchDirs = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), '/usr/bin', '/bin'];
  for (const dir of searchDirs) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Required POSIX utility not found on host PATH: ${name}`);
}

/**
 * Populates an isolated bin directory containing only whitelisted POSIX utilities
 * and the current Node executable, so real npm, openssl, security, xcodebuild,
 * and other host tools are unreachable on the subprocess PATH.
 */
function createIsolatedPosixBin(binDir) {
  mkdirSync(binDir, { recursive: true });
  for (const tool of REQUIRED_POSIX_TOOLS) {
    symlinkSync(findHostTool(tool), path.join(binDir, tool));
  }
  symlinkSync(process.execPath, path.join(binDir, 'node'));
  return path.join(binDir, 'bash');
}

/**
 * Isolated mock harness using a clean minimal environment, temp cwd/HOME/RUNNER_TEMP,
 * and mocked openssl/security/xcodebuild/plutil/PlistBuddy so tests never touch host
 * Keychains, Apple tools, real credentials, or the developer checkout.
 */
function createMockHarness(options = {}) {
  const {
    podfilePlatform = 'ios',
    xcodebuildBehavior = 'success',
    missingProfileUuid = '11111111-2222-3333-4444-555555555555',
    createArchiveOutput = true,
    teeBehavior = 'normal',
    exportAttempt1Output = null,
    exportAttempt1Exit = 0,
    exportAttempt1TrailingNewline = true,
    exportAttempt1IncludeNul = false,
    exportAttempt2Exit = 0,
  } = options;

  const root = makeTempDir();
  const workDir = path.join(root, 'mobile');
  const runnerTemp = path.join(root, 'runner-temp');
  const fakeHome = path.join(root, 'home');
  const binDir = path.join(root, 'bin');
  const logDir = path.join(root, 'logs');

  mkdirSync(path.join(workDir, 'ios'), { recursive: true });
  mkdirSync(path.join(workDir, 'scripts'), { recursive: true });
  mkdirSync(runnerTemp, { recursive: true });
  mkdirSync(path.join(fakeHome, 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'), {
    recursive: true,
  });
  mkdirSync(logDir, { recursive: true });

  const bashPath = createIsolatedPosixBin(binDir);

  writeFileSync(
    path.join(workDir, 'ios', 'Podfile'),
    podfilePlatform === 'tvos' ? "platform :tvos, '17.0'\n" : "platform :ios, '26.0'\n",
    'utf8',
  );

  writeFileSync(
    path.join(workDir, 'scripts', 'fetch-profiles.mjs'),
    `import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [folder, ...uuids] = process.argv.slice(2);
appendFileSync(${JSON.stringify(path.join(logDir, 'fetch-profiles.log'))}, JSON.stringify({
  uuids,
  hasKeyPath: Boolean(process.env.APP_STORE_CONNECT_API_KEY_PATH),
}) + '\\n');
for (const uuid of uuids) writeFileSync(path.join(folder, uuid + '.mobileprovision'), 'mock');
`,
    'utf8',
  );

  const mockKeychainPass = 'MOCK-OPENSSL-KEYCHAIN-PASS-DO-NOT-PRINT';
  writeExecutable(
    path.join(binDir, 'openssl'),
    `#!${bashPath}
set -euo pipefail
printf '%s\\n' ${JSON.stringify(mockKeychainPass)}
`,
  );

  writeExecutable(
    path.join(binDir, 'security'),
    `#!${bashPath}
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'security.log'))}
case "\${1:-}" in
  find-identity) echo '  1) MOCKHASH "Apple Development: Mock Signer (MOCKTEAM01)"' ;;
  cms) echo '<plist/>' ;;
esac
`,
  );

  writeExecutable(
    path.join(binDir, 'plutil'),
    `#!${bashPath}
echo "mock"
`,
  );

  const plistBuddyPath = path.join(binDir, 'PlistBuddy');
  writeExecutable(
    plistBuddyPath,
    `#!${bashPath}
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'plistbuddy.log'))}
: >> "\${@: -1}"
`,
  );

  writeExecutable(
    path.join(binDir, 'sleep'),
    `#!${bashPath}
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'sleep.log'))}
`,
  );

  if (teeBehavior === 'fail-on-export') {
    const realTee = findHostTool('tee');
    rmSync(path.join(binDir, 'tee'), { force: true });
    writeExecutable(
      path.join(binDir, 'tee'),
      `#!${bashPath}
set -euo pipefail
for arg in "$@"; do
  if [[ "$arg" == *"/export.log" ]]; then
    ${JSON.stringify(realTee)} "$@" || true
    exit 1
  fi
done
exec ${JSON.stringify(realTee)} "$@"
`,
    );
  }

  const exportOutputFixture = path.join(logDir, 'export-attempt-1.fixture');
  if (exportAttempt1Output !== null) {
    const text = exportAttempt1Output + (exportAttempt1TrailingNewline ? '\n' : '');
    const payload = exportAttempt1IncludeNul ? Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([0, 10])]) : Buffer.from(text, 'utf8');
    writeFileSync(exportOutputFixture, payload);
  }

  const attemptFile = path.join(logDir, 'attempts');
  const exportAttemptFile = path.join(logDir, 'export-attempts');
  writeExecutable(
    path.join(binDir, 'xcodebuild'),
    `#!${bashPath}
set -euo pipefail
printf 'CALL: %s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'xcodebuild.log'))}
archive_path=""
prev=""
is_export=0
for arg in "$@"; do
  if [[ "$prev" == "-archivePath" ]]; then
    archive_path="$arg"
  fi
  if [[ "$arg" == "-exportArchive" ]]; then
    is_export=1
  fi
  prev="$arg"
done
if [[ "$is_export" -eq 1 ]]; then
  ecount=0
  if [[ -r ${JSON.stringify(exportAttemptFile)} ]]; then
    IFS= read -r ecount < ${JSON.stringify(exportAttemptFile)} || true
  fi
  ecount=$(( \${ecount:-0} + 1 ))
  printf '%s\\n' "$ecount" > ${JSON.stringify(exportAttemptFile)}
  if [[ ${JSON.stringify(exportAttempt1Output !== null)} == "true" ]]; then
    if [[ "$ecount" -eq 1 ]]; then
      cat ${JSON.stringify(exportOutputFixture)}
      exit ${Number(exportAttempt1Exit)}
    fi
    exit ${Number(exportAttempt2Exit)}
  fi
  [[ ${JSON.stringify(xcodebuildBehavior)} == "export-fail" ]] && exit 1
  exit 0
fi
count=0
if [[ -r ${JSON.stringify(attemptFile)} ]]; then
  IFS= read -r count < ${JSON.stringify(attemptFile)} || true
fi
count=$(( \${count:-0} + 1 ))
printf '%s\\n' "$count" > ${JSON.stringify(attemptFile)}
make_archive() {
  if [[ ${JSON.stringify(createArchiveOutput)} == "true" && -n "$archive_path" ]]; then
    mkdir -p "$archive_path"
    printf '<plist/>\\n' > "$archive_path/Info.plist"
  fi
}
case ${JSON.stringify(xcodebuildBehavior)} in
  success|export-fail) make_archive; exit 0 ;;
  archive-fail) echo "error: mock compile error" >&2; exit 1 ;;
  retry-success)
    if [[ "$count" -eq 1 ]]; then
      echo "error: Build input file cannot be found: '/Profiles/${missingProfileUuid}.mobileprovision'"
      exit 1
    fi
    make_archive
    exit 0
    ;;
  retry-fail)
    if [[ "$count" -eq 1 ]]; then
      echo "error: Build input file cannot be found: '/Profiles/${missingProfileUuid}.mobileprovision'"
      exit 1
    fi
    echo "error: mock retry compile error" >&2
    exit 1
    ;;
  *) exit 2 ;;
esac
`,
  );

  const secrets = [
    'MOCK-PRIVATE-KEY-DO-NOT-PRINT-12345',
    'MOCK-P12-PASSWORD-DO-NOT-PRINT-67890',
    Buffer.from('MOCK-PKCS12-BYTES').toString('base64'),
    mockKeychainPass,
  ];

  // Explicit minimal environment: never inherit host BASH_ENV, SHELLOPTS, credentials, or overrides.
  const env = {
    HOME: fakeHome,
    RUNNER_TEMP: runnerTemp,
    PATH: [binDir].join(path.delimiter),
    PLISTBUDDY: plistBuddyPath,
    APPLE_TEAM_ID: 'MOCKTEAM01',
    APP_STORE_CONNECT_API_ISSUER_ID: '00000000-0000-0000-0000-000000000001',
    APP_STORE_CONNECT_API_KEY_ID: 'MOCKKEY01',
    APP_STORE_CONNECT_API_PRIVATE_KEY: secrets[0],
    IOS_DEVELOPMENT_CERTIFICATE_P12_BASE64: secrets[2],
    IOS_DEVELOPMENT_CERTIFICATE_PASSWORD: secrets[1],
    SQUIRMY_IOS_VERSION: '1.2.3',
    SQUIRMY_IOS_BUILD_NUMBER: '1700000000',
  };

  const run = (platform = 'ios') =>
    spawnSync(bashPath, ['--noprofile', '--norc', SCRIPT_PATH, platform], {
      cwd: workDir,
      env,
      encoding: 'utf8',
    });

  const readLog = (name) => {
    const file = path.join(logDir, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };

  return { runnerTemp, run, readLog, secrets };
}

const workflow = parseYaml(readFileSync(CI_WORKFLOW_PATH, 'utf8'));
const setupNodeAction = parseYaml(readFileSync(SETUP_NODE_ACTION_PATH, 'utf8'));
const testflightSteps = workflow.jobs.testflight.steps;

describe('ci.yml testflight workflow & platform guard (cross-platform)', () => {
  it('skips POSIX shell execution tests on native Windows and enables them on POSIX platforms', () => {
    expect(canRunPosixShellTests('win32')).toBe(false);
    expect(canRunPosixShellTests('darwin')).toBe(true);
    expect(canRunPosixShellTests('linux')).toBe(true);
  });

  it('reuses setup-node safely, excludes CAS, and enforces exact-only pre-signing Pods cache guards', () => {
    const setupStep = testflightSteps.find((s) => s.uses === './.github/actions/setup-node');
    expect(setupStep).toBeDefined();
    expect(setupStep.with).toEqual({
      'skip-electron-download': 'true',
      'install-args': '--prefer-offline',
    });

    expect(setupNodeAction.inputs['skip-electron-download']).toBeDefined();
    expect(setupNodeAction.inputs['install-args']).toBeDefined();
    expect(setupNodeAction.inputs['cache-node-modules'].default).toBe('false');

    // No compiler cache / CAS settings remain in testflight.
    expect(JSON.stringify(workflow.jobs.testflight)).not.toMatch(/CAS|COMPILATION_CACHE|cas_epoch|watch_sdk/);

    const restoreIdx = testflightSteps.findIndex((s) => s.id === 'pods_cache');
    const cleanIdx = testflightSteps.findIndex((s) => s.name === 'Clean partial CocoaPods cache on restore error');
    const prebuildIdx = testflightSteps.findIndex((s) => s.name.startsWith('Generate the native'));
    const sizeIdx = testflightSteps.findIndex((s) => s.id === 'pods_size');
    const saveIdx = testflightSteps.findIndex((s) => s.name === 'Save CocoaPods and React Native cache');
    const archiveIdx = testflightSteps.findIndex((s) => s.name === 'Archive and upload to TestFlight');

    expect(restoreIdx).toBeGreaterThan(-1);
    expect(restoreIdx).toBeLessThan(cleanIdx);
    expect(cleanIdx).toBeLessThan(prebuildIdx);
    expect(prebuildIdx).toBeLessThan(sizeIdx);
    expect(sizeIdx).toBeLessThan(saveIdx);
    expect(saveIdx).toBeLessThan(archiveIdx);

    const restoreStep = testflightSteps[restoreIdx];
    expect(restoreStep['continue-on-error']).toBe(true);
    expect(restoreStep['timeout-minutes']).toBe(5);
    expect(restoreStep.with['restore-keys']).toBeUndefined();
    expect(restoreStep.with.key).toContain("'apps/mobile/modules/**/*.podspec'");

    const cleanStep = testflightSteps[cleanIdx];
    expect(cleanStep.if).toBe("steps.pods_cache.outcome != 'success'");

    const sizeStep = testflightSteps[sizeIdx];
    const saveStep = testflightSteps[saveIdx];
    for (const guard of [
      "matrix.platform == 'ios'",
      "steps.pods_cache.outcome == 'success'",
      "steps.pods_cache.outputs.cache-hit != 'true'",
      "steps.pods_cache.outputs.cache-primary-key != ''",
    ]) {
      expect(sizeStep.if).toContain(guard);
      expect(saveStep.if).toContain(guard);
    }
    expect(saveStep.if).toContain("steps.pods_size.outputs.save == 'true'");
    expect(sizeStep['continue-on-error']).toBe(true);
    expect(saveStep['continue-on-error']).toBe(true);
    expect(saveStep['timeout-minutes']).toBe(5);
  });
});

describe.skipIf(!canRunPosixShellTests())('upload-testflight.sh & workflow shell steps (POSIX)', () => {
  it.each([
    ['ios', 'iOS'],
    ['tvos', 'tvOS'],
  ])('preserves %s archiving, signing, symbols, timing output, and cleanup', (arg, expectedPlatform) => {
    const h = createMockHarness({ podfilePlatform: arg });
    const res = h.run(arg);

    expect(res.status, res.stderr).toBe(0);
    const [archiveCall, exportCall] = h.readLog('xcodebuild.log').trim().split('\n');
    expect(archiveCall).toContain(`-destination generic/platform=${expectedPlatform}`);
    expect(archiveCall).toContain('CODE_SIGN_STYLE=Automatic');
    expect(archiveCall).toContain('DEVELOPMENT_TEAM=MOCKTEAM01');
    expect(archiveCall).not.toContain('COMPILATION_CACHE_ENABLE_CACHING');
    expect(archiveCall).not.toContain('DEBUG_INFORMATION_FORMAT=dwarf');
    expect(exportCall).toContain('-exportArchive');

    expect(h.readLog('plistbuddy.log')).toContain('Add :method string app-store-connect');
    expect(h.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(h.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(res.stdout).toMatch(
      new RegExp(`^TestFlight timing \\(${expectedPlatform}, success\\): archive=\\d+s export=\\d+s total=\\d+s$`, 'm'),
    );
    expect(res.stdout).toMatch(
      new RegExp(
        `^::notice::TestFlight timing \\(${expectedPlatform}, success\\): archive=\\d+s export=\\d+s total=\\d+s$`,
        'm',
      ),
    );
    for (const secret of h.secrets) {
      expect(`${res.stdout}\n${res.stderr}`).not.toContain(secret);
    }
  });

  it('fetches missing Watch provisioning profiles and retries archive on success', () => {
    const missingUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const retryHarness = createMockHarness({ xcodebuildBehavior: 'retry-success', missingProfileUuid: missingUuid });
    const retryRes = retryHarness.run('ios');
    expect(retryRes.status, retryRes.stderr).toBe(0);
    expect(retryHarness.readLog('xcodebuild.log').trim().split('\n')).toHaveLength(3);
    expect(JSON.parse(retryHarness.readLog('fetch-profiles.log').trim())).toEqual({
      uuids: [missingUuid],
      hasKeyPath: true,
    });
    expect(retryRes.stdout).toMatch(
      /^TestFlight timing \(iOS, success\): archive=\d+s profile_fetch=\d+s retry=\d+s export=\d+s total=\d+s$/m,
    );
    expect(retryRes.stdout).toMatch(
      /^::notice::TestFlight timing \(iOS, success\): archive=\d+s profile_fetch=\d+s retry=\d+s export=\d+s total=\d+s$/m,
    );
  });

  it('logs archive-retry-failed timing and cleans up when Watch profile retry archive fails', () => {
    const missingUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const retryFail = createMockHarness({ xcodebuildBehavior: 'retry-fail', missingProfileUuid: missingUuid });
    const retryFailRes = retryFail.run('ios');
    expect(retryFailRes.status).toBe(1);
    expect(retryFail.readLog('xcodebuild.log').trim().split('\n')).toHaveLength(2);
    expect(retryFail.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(retryFail.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(retryFailRes.stdout).toMatch(
      /^TestFlight timing \(iOS, archive-retry-failed\): archive=\d+s profile_fetch=\d+s retry=\d+s total=\d+s$/m,
    );
    expect(retryFailRes.stdout).toMatch(
      /^::notice::TestFlight timing \(iOS, archive-retry-failed\): archive=\d+s profile_fetch=\d+s retry=\d+s total=\d+s$/m,
    );
  });

  it('logs archive-failed timing without fetching profiles on non-profile archive failure', () => {
    const archiveFail = createMockHarness({ xcodebuildBehavior: 'archive-fail' });
    const failRes = archiveFail.run('ios');
    expect(failRes.status).toBe(1);
    expect(archiveFail.readLog('xcodebuild.log').trim().split('\n')).toHaveLength(1);
    expect(archiveFail.readLog('fetch-profiles.log')).toBe('');
    expect(archiveFail.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(archiveFail.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(failRes.stdout).toMatch(/^TestFlight timing \(iOS, archive-failed\): archive=\d+s total=\d+s$/m);
    expect(failRes.stdout).toMatch(/^::notice::TestFlight timing \(iOS, archive-failed\): archive=\d+s total=\d+s$/m);
  });

  it('logs export-failed timing and cleans up when archive export fails', () => {
    const exportFail = createMockHarness({ xcodebuildBehavior: 'export-fail' });
    const exportFailRes = exportFail.run('ios');
    expect(exportFailRes.status).toBe(1);
    expect(exportFail.readLog('xcodebuild.log').trim().split('\n')).toHaveLength(2);
    expect(exportFail.readLog('sleep.log')).toBe('');
    expect(exportFail.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(exportFail.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(exportFailRes.stdout).toMatch(/^TestFlight timing \(iOS, export-failed\): archive=\d+s export=\d+s total=\d+s$/m);
    expect(exportFailRes.stdout).toMatch(
      /^::notice::TestFlight timing \(iOS, export-failed\): archive=\d+s export=\d+s total=\d+s$/m,
    );
  });

  const exactTransientExportLines = [
    '2026-12-29 19:22:33.456 xcodebuild[66265:163637] [MT] IDEDistribution: -[IDEDistributionLogging _createLoggingBundleAtPath:]: Created bundle at path "/var/folders/ab/cd/T/Squirmy_2026-12-29_19-22-33.456.xcdistributionlogs".',
    'error: exportArchive The network connection was lost.',
    '** EXPORT FAILED **',
    "error: exportArchive No profiles for 'com.isaacthoman.squirmy.Clip' were found",
    "  Xcode couldn't find any iOS App Store provisioning profiles matching 'com.isaacthoman.squirmy.Clip'.",
  ];

  it.each([
    ['exact job 163084203786 order', exactTransientExportLines.join('\n')],
    [
      'reordered stdout/stderr lines with blank lines',
      [
        exactTransientExportLines[0],
        '',
        exactTransientExportLines[3],
        exactTransientExportLines[4],
        exactTransientExportLines[1],
        '   ',
        exactTransientExportLines[2],
      ].join('\n'),
    ],
  ])('retries iOS export once reusing the archive on transient pre-upload provisioning failure (%s)', (_label, output) => {
    const h = createMockHarness({
      exportAttempt1Output: output,
      exportAttempt1Exit: 70,
      exportAttempt2Exit: 0,
    });
    const res = h.run('ios');

    expect(res.status, res.stderr).toBe(0);
    const calls = h.readLog('xcodebuild.log').trim().split('\n');
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain(' archive');
    expect(calls[1]).toContain('-exportArchive');
    expect(calls[2]).toBe(calls[1]);
    expect(h.readLog('sleep.log').trim()).toBe('15');
    expect(h.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(h.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(res.stdout).toMatch(
      /^TestFlight timing \(iOS, success\): archive=\d+s export=\d+s export_retry=\d+s total=\d+s$/m,
    );
    expect(res.stdout).toMatch(
      /^::notice::TestFlight timing \(iOS, success\): archive=\d+s export=\d+s export_retry=\d+s total=\d+s$/m,
    );
    for (const secret of h.secrets) {
      expect(`${res.stdout}\n${res.stderr}`).not.toContain(secret);
    }
  });

  it('bounds iOS export retry to one attempt and emits export-retry-failed when retry also fails', () => {
    const h = createMockHarness({
      exportAttempt1Output: exactTransientExportLines.join('\n'),
      exportAttempt1Exit: 70,
      exportAttempt2Exit: 70,
    });
    const res = h.run('ios');

    expect(res.status).toBe(1);
    const calls = h.readLog('xcodebuild.log').trim().split('\n');
    expect(calls).toHaveLength(3);
    expect(h.readLog('sleep.log').trim()).toBe('15');
    expect(h.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(h.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(res.stdout).toMatch(
      /^TestFlight timing \(iOS, export-retry-failed\): archive=\d+s export=\d+s export_retry=\d+s total=\d+s$/m,
    );
    expect(res.stdout).toMatch(
      /^::notice::TestFlight timing \(iOS, export-retry-failed\): archive=\d+s export=\d+s export_retry=\d+s total=\d+s$/m,
    );
  });

  it.each([
    [
      'network drop alone (ambiguous upload)',
      {
        exportAttempt1Output: [exactTransientExportLines[0], exactTransientExportLines[1], exactTransientExportLines[2]].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'missing profile without network drop (permanent config error)',
      {
        exportAttempt1Output: [
          exactTransientExportLines[0],
          exactTransientExportLines[2],
          exactTransientExportLines[3],
          exactTransientExportLines[4],
        ].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'extra upload progress line present',
      {
        exportAttempt1Output: [...exactTransientExportLines, 'Progress 30%: Uploading archive to App Store Connect...'].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'unexpected extra diagnostic line present',
      {
        exportAttempt1Output: [...exactTransientExportLines, 'error: exportArchive Cloud signing permission error.'].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'mismatched bundle identifier between profile diagnostics',
      {
        exportAttempt1Output: [
          exactTransientExportLines[0],
          exactTransientExportLines[1],
          exactTransientExportLines[2],
          "error: exportArchive No profiles for 'com.isaacthoman.squirmy.Clip' were found",
          "  Xcode couldn't find any iOS App Store provisioning profiles matching 'com.isaacthoman.squirmy'.",
        ].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'truncated log missing EXPORT FAILED banner',
      {
        exportAttempt1Output: [
          exactTransientExportLines[0],
          exactTransientExportLines[1],
          exactTransientExportLines[3],
          exactTransientExportLines[4],
        ].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'truncated final line without trailing newline',
      {
        exportAttempt1Output: exactTransientExportLines.join('\n'),
        exportAttempt1Exit: 70,
        exportAttempt1TrailingNewline: false,
      },
    ],
    [
      'binary/NUL corruption in export log',
      {
        exportAttempt1Output: exactTransientExportLines.join('\n'),
        exportAttempt1Exit: 70,
        exportAttempt1IncludeNul: true,
      },
    ],
    [
      'tee pipe failure on failed export',
      {
        exportAttempt1Output: exactTransientExportLines.join('\n'),
        exportAttempt1Exit: 70,
        teeBehavior: 'fail-on-export',
      },
    ],
    [
      'tee pipe failure when xcodebuild succeeded (must never re-upload)',
      {
        exportAttempt1Output: exactTransientExportLines.join('\n'),
        exportAttempt1Exit: 0,
        teeBehavior: 'fail-on-export',
      },
    ],
    [
      'duplicate profile diagnostic pair',
      {
        exportAttempt1Output: [
          ...exactTransientExportLines,
          exactTransientExportLines[3],
          exactTransientExportLines[4],
        ].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'duplicate network-loss diagnostic line',
      {
        exportAttempt1Output: [...exactTransientExportLines, exactTransientExportLines[1]].join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
    [
      'overlong export log (>= 8192 bytes)',
      {
        exportAttempt1Output: `${'\n'.repeat(8192)}${exactTransientExportLines.join('\n')}`,
        exportAttempt1Exit: 70,
      },
    ],
    [
      'overlong export log with trailing NUL byte',
      {
        exportAttempt1Output: `${'\n'.repeat(102400)}${exactTransientExportLines.join('\n')}`,
        exportAttempt1Exit: 70,
        exportAttempt1IncludeNul: true,
      },
    ],
    ...[126, 127, 130, 137, 143].map((code) => [
      `shell/signal exit ${code}`,
      {
        exportAttempt1Output: exactTransientExportLines.join('\n'),
        exportAttempt1Exit: code,
      },
    ]),
    [
      'missing archive bundle on disk',
      {
        exportAttempt1Output: exactTransientExportLines.join('\n'),
        exportAttempt1Exit: 70,
        createArchiveOutput: false,
      },
    ],
    [
      'tvOS platform excluded',
      {
        platform: 'tvos',
        podfilePlatform: 'tvos',
        exportAttempt1Output: exactTransientExportLines.join('\n'),
        exportAttempt1Exit: 70,
      },
    ],
  ])('fails closed without retrying export on %s', (_label, cfg) => {
    const platform = cfg.platform ?? 'ios';
    const expectedPlatform = platform === 'tvos' ? 'tvOS' : 'iOS';
    const h = createMockHarness(cfg);
    const res = h.run(platform);

    expect(res.status).toBe(1);
    expect(h.readLog('xcodebuild.log').trim().split('\n')).toHaveLength(2);
    expect(h.readLog('sleep.log')).toBe('');
    expect(res.stdout).toMatch(
      new RegExp(`^TestFlight timing \\(${expectedPlatform}, export-failed\\): archive=\\d+s export=\\d+s total=\\d+s$`, 'm'),
    );
    expect(res.stdout).toMatch(
      new RegExp(
        `^::notice::TestFlight timing \\(${expectedPlatform}, export-failed\\): archive=\\d+s export=\\d+s total=\\d+s$`,
        'm',
      ),
    );
  });

  it('rejects Podfile platform mismatch before creating a signing keychain', () => {
    const mismatch = createMockHarness({ podfilePlatform: 'ios' });
    expect(mismatch.run('tvos').status).toBe(1);
    expect(mismatch.readLog('security.log')).toBe('');
  });

  it('executes the actual setup-node install step in a temp cwd with clean env and stub npm', () => {
    const setupStep = testflightSteps.find((s) => s.uses === './.github/actions/setup-node');
    const installStep = setupNodeAction.runs.steps.find((s) => s.name === 'Install dependencies');

    const tmp = makeTempDir();
    const workDir = path.join(tmp, 'work');
    const fakeHome = path.join(tmp, 'home');
    const binDir = path.join(tmp, 'bin');
    const npmLog = path.join(tmp, 'npm.log');
    mkdirSync(workDir, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    const bashPath = createIsolatedPosixBin(binDir);

    writeExecutable(
      path.join(binDir, 'npm'),
      `#!${bashPath}
printf 'ELECTRON_SKIP=%s ARGS=%s\\n' "\${ELECTRON_SKIP_BINARY_DOWNLOAD:-}" "$*" > ${JSON.stringify(npmLog)}
`,
    );

    const res = spawnSync(bashPath, ['--noprofile', '--norc', '-c', installStep.run], {
      cwd: workDir,
      env: {
        HOME: fakeHome,
        PATH: [binDir].join(path.delimiter),
        INSTALL_ARGS: setupStep.with['install-args'],
        IGNORE_SCRIPTS: 'false',
        REBUILD_PACKAGES: '',
        SKIP_ELECTRON_DOWNLOAD: setupStep.with['skip-electron-download'],
      },
      encoding: 'utf8',
    });

    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(npmLog, 'utf8').trim()).toBe('ELECTRON_SKIP=1 ARGS=clean-install --no-audit --no-fund --prefer-offline');
  });

  it('executes actual ci.yml clean-on-restore-error and Pods size-guard steps in clean temp HOME', () => {
    const cleanStep = testflightSteps.find((s) => s.name === 'Clean partial CocoaPods cache on restore error');
    const sizeStep = testflightSteps.find((s) => s.id === 'pods_size');

    const tmp = makeTempDir();
    const workDir = path.join(tmp, 'work');
    const fakeHome = path.join(tmp, 'home');
    const binDir = path.join(tmp, 'bin');
    const ghOutput = path.join(tmp, 'github-output');
    mkdirSync(workDir, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    const bashPath = createIsolatedPosixBin(binDir);

    const cleanEnv = (extra = {}) => ({
      HOME: fakeHome,
      PATH: [binDir].join(path.delimiter),
      GITHUB_OUTPUT: ghOutput,
      ...extra,
    });

    // Clean step removes only the three Pods/RN cache directories under temp HOME.
    const targetDirs = [
      path.join(fakeHome, 'Library', 'Caches', 'ReactNative'),
      path.join(fakeHome, 'Library', 'Caches', 'CocoaPods'),
      path.join(fakeHome, '.cocoapods', 'repos'),
    ];
    for (const dir of targetDirs) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'stale'), 'x', 'utf8');
    }
    const siblingKeep = path.join(fakeHome, 'Library', 'Caches', 'KeepMe', 'keep.txt');
    mkdirSync(path.dirname(siblingKeep), { recursive: true });
    writeFileSync(siblingKeep, 'keep', 'utf8');

    const cleanRes = spawnSync(bashPath, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', cleanStep.run], {
      cwd: workDir,
      env: cleanEnv(),
      encoding: 'utf8',
    });
    expect(cleanRes.status, cleanRes.stderr).toBe(0);
    for (const dir of targetDirs) {
      expect(existsSync(dir)).toBe(false);
    }
    expect(readFileSync(siblingKeep, 'utf8')).toBe('keep');

    const runActualGuard = (extra = {}) => {
      writeFileSync(ghOutput, '', 'utf8');
      return spawnSync(bashPath, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', sizeStep.run], {
        cwd: workDir,
        env: cleanEnv(extra),
        encoding: 'utf8',
      });
    };

    // Missing directories -> nonfatal warning, save=false.
    const missing = runActualGuard();
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stdout).toContain('::warning::Skipping TestFlight CocoaPods+RN cache save:');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=false');

    // Partial directory (1 of 3 exists, within default limit even under hostile host PODS_CACHE_MAX_KB=1).
    mkdirSync(path.join(fakeHome, 'Library', 'Caches', 'CocoaPods'), { recursive: true });
    writeFileSync(path.join(fakeHome, 'Library', 'Caches', 'CocoaPods', 'pod.tar'), Buffer.alloc(16 * 1024, 1));
    const partial = runActualGuard();
    expect(partial.status, partial.stderr).toBe(0);
    expect(partial.stdout).not.toContain('::warning::');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=true');

    // Over explicit threshold -> nonfatal warning with actual measured size, save=false.
    const over = runActualGuard({ PODS_CACHE_MAX_KB: '1' });
    expect(over.status, over.stderr).toBe(0);
    expect(over.stdout).toContain('::warning::Skipping TestFlight CocoaPods+RN cache save:');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=false');
  });

  it('executes actual ci.yml TestFlight prebuild timing step and emits both raw log and safe ::notice::', () => {
    const prebuildStep = testflightSteps.find((s) => s.name.startsWith('Generate the native'));
    expect(prebuildStep).toBeDefined();

    const tmp = makeTempDir();
    const workDir = path.join(tmp, 'work');
    const binDir = path.join(tmp, 'bin');
    const npxLog = path.join(tmp, 'npx.log');
    mkdirSync(workDir, { recursive: true });
    const bashPath = createIsolatedPosixBin(binDir);

    writeExecutable(
      path.join(binDir, 'npx'),
      `#!${bashPath}
printf '%s\\n' "$*" > ${JSON.stringify(npxLog)}
`,
    );

    const runPrebuild = (platformName, cacheHit) => {
      const rendered = prebuildStep.run
        .replaceAll('${{ matrix.name }}', platformName)
        .replaceAll("${{ steps.pods_cache.outputs.cache-hit == 'true' && 'true' || 'false' }}", cacheHit);
      expect(rendered).not.toContain('${{');
      return spawnSync(bashPath, ['--noprofile', '--norc', '-c', rendered], {
        cwd: workDir,
        env: { PATH: binDir },
        encoding: 'utf8',
      });
    };

    const hitRes = runPrebuild('iOS', 'true');
    expect(hitRes.status, hitRes.stderr).toBe(0);
    expect(readFileSync(npxLog, 'utf8').trim()).toBe('expo prebuild --platform ios --clean');
    expect(hitRes.stdout).toMatch(/^TestFlight prebuild timing \(iOS\): prebuild=\d+s pods_cache_hit=true$/m);
    expect(hitRes.stdout).toMatch(/^::notice::TestFlight prebuild timing \(iOS\): prebuild=\d+s pods_cache_hit=true$/m);

    const missRes = runPrebuild('tvOS', 'false');
    expect(missRes.status, missRes.stderr).toBe(0);
    expect(missRes.stdout).toMatch(/^TestFlight prebuild timing \(tvOS\): prebuild=\d+s pods_cache_hit=false$/m);
    expect(missRes.stdout).toMatch(/^::notice::TestFlight prebuild timing \(tvOS\): prebuild=\d+s pods_cache_hit=false$/m);
  });
});
