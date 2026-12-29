import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(SCRIPT_DIR, 'upload-testflight.sh');

const tempDirs = [];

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

/**
 * Sets up a fully isolated mock environment so tests never touch any real keychain,
 * real xcodebuild, real certificates, or the host's $HOME/Library.
 */
function createMockHarness(options = {}) {
  const {
    podfilePlatform = 'ios',
    xcodebuildBehavior = 'success',
    missingProfileUuid = '11111111-2222-3333-4444-555555555555',
    fetchProfilesExitCode = 0,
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
  mkdirSync(binDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });

  const podfileHeader = podfilePlatform === 'tvos' ? "platform :tvos, '17.0'\n" : "platform :ios, '26.0'\n";
  writeFileSync(path.join(workDir, 'ios', 'Podfile'), podfileHeader, 'utf8');

  // Stub fetch-profiles.mjs so the watch retry path never touches App Store Connect.
  writeFileSync(
    path.join(workDir, 'scripts', 'fetch-profiles.mjs'),
    `import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [folder, ...uuids] = process.argv.slice(2);
appendFileSync(${JSON.stringify(path.join(logDir, 'fetch-profiles.log'))}, JSON.stringify({
  folder,
  uuids,
  hasKeyPath: Boolean(process.env.APP_STORE_CONNECT_API_KEY_PATH),
  keyId: process.env.APP_STORE_CONNECT_API_KEY_ID,
  issuer: process.env.APP_STORE_CONNECT_API_ISSUER_ID,
}) + '\\n');
for (const uuid of uuids) {
  writeFileSync(path.join(folder, uuid + '.mobileprovision'), 'mock-profile');
}
process.exit(${fetchProfilesExitCode});
`,
    'utf8',
  );

  // Mock security CLI: records calls, answers identity check, and handles delete-keychain.
  writeExecutable(
    path.join(binDir, 'security'),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'security.log'))}
case "\${1:-}" in
  find-identity)
    echo '  1) MOCKHASH "Apple Development: Mock Signer (MOCKTEAM01)"'
    ;;
  cms)
    echo '<plist/>'
    ;;
  *)
    ;;
esac
`,
  );

  // Mock plutil CLI for describe_profiles.
  writeExecutable(
    path.join(binDir, 'plutil'),
    `#!/usr/bin/env bash
set -euo pipefail
case "\${2:-}" in
  Name) echo "Mock Profile" ;;
  Entitlements.application-identifier) echo "MOCKTEAM01.com.isaacthoman.squirmy" ;;
  Platform) echo '["iOS"]' ;;
  *) echo "mock" ;;
esac
`,
  );

  // Mock PlistBuddy CLI so the test runs identically on macOS and Linux CI.
  const plistBuddyPath = path.join(binDir, 'PlistBuddy');
  writeExecutable(
    plistBuddyPath,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'plistbuddy.log'))}
touch "\${@: -1}"
`,
  );

  // Mock xcodebuild CLI: logs full argument vectors and simulates success, retry, and failures.
  const attemptFile = path.join(logDir, 'xcodebuild-archive-attempts');
  writeExecutable(
    path.join(binDir, 'xcodebuild'),
    `#!/usr/bin/env bash
set -euo pipefail
printf 'CALL:' >> ${JSON.stringify(path.join(logDir, 'xcodebuild.log'))}
for arg in "$@"; do
  printf ' %s' "$arg" >> ${JSON.stringify(path.join(logDir, 'xcodebuild.log'))}
done
printf '\\n' >> ${JSON.stringify(path.join(logDir, 'xcodebuild.log'))}

is_export=0
for arg in "$@"; do
  if [[ "$arg" == "-exportArchive" ]]; then
    is_export=1
    break
  fi
done

behavior=${JSON.stringify(xcodebuildBehavior)}
if [[ "$is_export" -eq 1 ]]; then
  if [[ "$behavior" == "export-fail" ]]; then
    echo "error: mock exportArchive failed" >&2
    exit 1
  fi
  echo "mock exportArchive succeeded"
  exit 0
fi

count=0
if [[ -f ${JSON.stringify(attemptFile)} ]]; then
  count=$(cat ${JSON.stringify(attemptFile)})
fi
count=$((count + 1))
printf '%s' "$count" > ${JSON.stringify(attemptFile)}

case "$behavior" in
  success)
    echo "mock archive succeeded"
    exit 0
    ;;
  archive-fail)
    echo "error: mock Swift compile error" >&2
    exit 1
    ;;
  retry-success)
    if [[ "$count" -eq 1 ]]; then
      echo "error: Build input file cannot be found: '/Users/runner/Library/Developer/Xcode/UserData/Provisioning Profiles/${missingProfileUuid}.mobileprovision'"
      exit 1
    fi
    echo "mock archive retry succeeded"
    exit 0
    ;;
  retry-fail)
    if [[ "$count" -eq 1 ]]; then
      echo "error: Build input file cannot be found: '/Users/runner/Library/Developer/Xcode/UserData/Provisioning Profiles/${missingProfileUuid}.mobileprovision'"
      exit 1
    fi
    echo "error: mock archive retry failed" >&2
    exit 1
    ;;
  export-fail)
    echo "mock archive succeeded"
    exit 0
    ;;
  *)
    echo "unknown behavior: $behavior" >&2
    exit 2
    ;;
esac
`,
  );

  const secretKey = 'MOCK-PRIVATE-KEY-DO-NOT-PRINT-12345';
  const secretPass = 'MOCK-P12-PASSWORD-DO-NOT-PRINT-67890';
  const secretP12B64 = Buffer.from('MOCK-PKCS12-BYTES').toString('base64');

  const baseEnv = {
    ...process.env,
    HOME: fakeHome,
    RUNNER_TEMP: runnerTemp,
    PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    PLISTBUDDY: plistBuddyPath,
    APPLE_TEAM_ID: 'MOCKTEAM01',
    APP_STORE_CONNECT_API_ISSUER_ID: '00000000-0000-0000-0000-000000000001',
    APP_STORE_CONNECT_API_KEY_ID: 'MOCKKEY01',
    APP_STORE_CONNECT_API_PRIVATE_KEY: secretKey,
    IOS_DEVELOPMENT_CERTIFICATE_P12_BASE64: secretP12B64,
    IOS_DEVELOPMENT_CERTIFICATE_PASSWORD: secretPass,
    SQUIRMY_IOS_VERSION: '1.2.3',
    SQUIRMY_IOS_BUILD_NUMBER: '1700000000',
  };
  delete baseEnv.SQUIRMY_XCODE_CAS_PATH;
  delete baseEnv.SQUIRMY_XCODE_CAS_LIMIT_SIZE;

  function run(platform = 'ios', extraEnv = {}) {
    return spawnSync('bash', [SCRIPT_PATH, platform], {
      cwd: workDir,
      env: { ...baseEnv, ...extraEnv },
      encoding: 'utf8',
    });
  }

  function readLog(name) {
    const file = path.join(logDir, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  }

  return { root, workDir, runnerTemp, fakeHome, run, readLog, secrets: [secretKey, secretPass, secretP12B64] };
}

describe('upload-testflight.sh', () => {
  it('preserves default local iOS and tvOS behavior without CAS and cleans up temporary credentials', () => {
    for (const [arg, expectedPlatform] of [
      ['ios', 'iOS'],
      ['tvos', 'tvOS'],
    ]) {
      const harness = createMockHarness({ podfilePlatform: arg });
      const result = harness.run(arg);

      expect(result.status, result.stderr).toBe(0);

      const xcodeCalls = harness.readLog('xcodebuild.log').trim().split('\n');
      expect(xcodeCalls).toHaveLength(2);

      const [archiveCall, exportCall] = xcodeCalls;
      expect(archiveCall).toContain(`-destination generic/platform=${expectedPlatform}`);
      expect(archiveCall).toContain('CODE_SIGN_STYLE=Automatic');
      expect(archiveCall).toContain('DEVELOPMENT_TEAM=MOCKTEAM01');
      expect(archiveCall).toContain('MARKETING_VERSION=1.2.3');
      expect(archiveCall).toContain('CURRENT_PROJECT_VERSION=1700000000');
      expect(archiveCall).not.toContain('COMPILATION_CACHE_ENABLE_CACHING');
      expect(archiveCall).not.toContain('DEBUG_INFORMATION_FORMAT=dwarf');
      expect(exportCall).toContain('-exportArchive');

      const plistOps = harness.readLog('plistbuddy.log');
      expect(plistOps).toContain('Add :method string app-store-connect');
      expect(plistOps).toContain('Add :destination string upload');
      expect(plistOps).toContain('Add :signingStyle string automatic');
      expect(plistOps).toContain('Add :teamID string MOCKTEAM01');
      expect(plistOps).toContain('Add :manageAppVersionAndBuildNumber bool false');

      const securityLog = harness.readLog('security.log');
      expect(securityLog).toContain('create-keychain');
      expect(securityLog).toContain('import');
      expect(securityLog).toContain('delete-keychain');

      // Signing directory must be removed by the EXIT trap.
      expect(readdirSync(harness.runnerTemp).filter((entry) => entry.startsWith('squirmy-testflight.'))).toEqual([]);

      // Timing summary is non-sensitive and prints neither credentials nor passwords.
      expect(result.stdout).toMatch(
        new RegExp(`TestFlight timing \\(${expectedPlatform}, success\\): cas=disabled archive=\\d+s export=\\d+s total=\\d+s`),
      );
      const combinedOutput = `${result.stdout}\n${result.stderr}`;
      for (const secret of harness.secrets) {
        expect(combinedOutput).not.toContain(secret);
      }
    }
  });

  it('enables opt-in LLVM CAS on cold cache miss without weakening crash symbols or signing', () => {
    const harness = createMockHarness({ podfilePlatform: 'ios' });
    const casPath = path.join(harness.root, 'caches', 'squirmy-testflight-cas');
    expect(existsSync(casPath)).toBe(false);

    const result = harness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: casPath,
      SQUIRMY_XCODE_CAS_LIMIT_SIZE: '1024M',
    });

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(casPath)).toBe(true);

    const [archiveCall, exportCall] = harness.readLog('xcodebuild.log').trim().split('\n');
    expect(archiveCall).toContain('COMPILATION_CACHE_ENABLE_CACHING=YES');
    expect(archiveCall).toContain(`COMPILATION_CACHE_CAS_PATH=${casPath}`);
    expect(archiveCall).toContain('COMPILATION_CACHE_LIMIT_SIZE=1024M');
    expect(archiveCall).toContain('SWIFT_ENABLE_PREFIX_MAPPING=YES');
    expect(archiveCall).toContain('SWIFT_ENABLE_PROJECT_PREFIX_MAPPING=YES');
    expect(archiveCall).toContain('CLANG_ENABLE_PREFIX_MAPPING=YES');
    expect(archiveCall).toContain('CLANG_ENABLE_PROJECT_PREFIX_MAPPING=YES');
    // Production archives must keep Xcode's default dwarf-with-dsym crash symbols.
    expect(archiveCall).not.toContain('DEBUG_INFORMATION_FORMAT=dwarf');
    expect(exportCall).toContain('-exportArchive');

    expect(result.stdout).toMatch(
      /TestFlight timing \(iOS, success\): cas=enabled archive=\d+s export=\d+s total=\d+s/,
    );
    expect(readdirSync(harness.runnerTemp).filter((entry) => entry.startsWith('squirmy-testflight.'))).toEqual([]);

    // Re-running against an already-populated CAS directory preserves existing CAS entries.
    const markerFile = path.join(casPath, 'cas-marker');
    writeFileSync(markerFile, 'cached-object', 'utf8');
    const warmResult = harness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: casPath,
      SQUIRMY_XCODE_CAS_LIMIT_SIZE: '1024M',
    });
    expect(warmResult.status, warmResult.stderr).toBe(0);
    expect(readFileSync(markerFile, 'utf8')).toBe('cached-object');
  });

  it('preserves Watch provisioning profile retry with CAS enabled and logs retry timing', () => {
    const missingUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const harness = createMockHarness({
      podfilePlatform: 'ios',
      xcodebuildBehavior: 'retry-success',
      missingProfileUuid: missingUuid,
    });
    const casPath = path.join(harness.root, 'caches', 'cas');

    const result = harness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: casPath,
      SQUIRMY_XCODE_CAS_LIMIT_SIZE: '1024M',
    });

    expect(result.status, result.stderr).toBe(0);

    const xcodeCalls = harness.readLog('xcodebuild.log').trim().split('\n');
    expect(xcodeCalls).toHaveLength(3);
    expect(xcodeCalls[0]).toContain(`COMPILATION_CACHE_CAS_PATH=${casPath}`);
    expect(xcodeCalls[1]).toContain(`COMPILATION_CACHE_CAS_PATH=${casPath}`);
    expect(xcodeCalls[2]).toContain('-exportArchive');

    const fetchRecords = harness.readLog('fetch-profiles.log').trim().split('\n').map((line) => JSON.parse(line));
    expect(fetchRecords).toHaveLength(1);
    expect(fetchRecords[0].uuids).toEqual([missingUuid]);
    expect(fetchRecords[0].hasKeyPath).toBe(true);

    expect(result.stdout).toMatch(
      /TestFlight timing \(iOS, success\): cas=enabled archive=\d+s profile_fetch=\d+s retry=\d+s export=\d+s total=\d+s/,
    );
    expect(readdirSync(harness.runnerTemp).filter((entry) => entry.startsWith('squirmy-testflight.'))).toEqual([]);
  });

  it('fails on real archive compile errors without retrying and still cleans up temporary credentials', () => {
    const harness = createMockHarness({
      podfilePlatform: 'ios',
      xcodebuildBehavior: 'archive-fail',
    });
    const casPath = path.join(harness.root, 'caches', 'cas');

    const result = harness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: casPath,
      SQUIRMY_XCODE_CAS_LIMIT_SIZE: '1024M',
    });

    expect(result.status).toBe(1);
    expect(harness.readLog('xcodebuild.log').trim().split('\n')).toHaveLength(1);
    expect(harness.readLog('fetch-profiles.log')).toBe('');
    expect(harness.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(harness.runnerTemp).filter((entry) => entry.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(result.stdout).toMatch(/TestFlight timing \(iOS, archive-failed\): cas=enabled archive=\d+s total=\d+s/);
  });

  it('fails when retry archive fails or exportArchive fails and cleans up temporary credentials', () => {
    for (const [behavior, expectedStatus] of [
      ['retry-fail', 'archive-retry-failed'],
      ['export-fail', 'export-failed'],
    ]) {
      const harness = createMockHarness({
        podfilePlatform: 'ios',
        xcodebuildBehavior: behavior,
      });

      const result = harness.run('ios', {
        SQUIRMY_XCODE_CAS_PATH: path.join(harness.root, 'caches', 'cas'),
      });

      expect(result.status).toBe(1);
      expect(harness.readLog('security.log')).toContain('delete-keychain');
      expect(readdirSync(harness.runnerTemp).filter((entry) => entry.startsWith('squirmy-testflight.'))).toEqual([]);
      expect(result.stdout).toContain(`TestFlight timing (iOS, ${expectedStatus}): cas=enabled`);
    }
  });

  it('rejects invalid CAS limit sizes, unsafe CAS paths inside RUNNER_TEMP, and platform Podfile mismatches', () => {
    const invalidLimitHarness = createMockHarness({ podfilePlatform: 'ios' });
    const invalidLimit = invalidLimitHarness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: path.join(invalidLimitHarness.root, 'caches', 'cas'),
      SQUIRMY_XCODE_CAS_LIMIT_SIZE: '1024M;rm -rf /',
    });
    expect(invalidLimit.status).toBe(1);
    expect(invalidLimit.stderr).toContain('Invalid SQUIRMY_XCODE_CAS_LIMIT_SIZE');
    expect(invalidLimitHarness.readLog('security.log')).toBe('');

    const unsafePathHarness = createMockHarness({ podfilePlatform: 'ios' });
    const unsafePath = unsafePathHarness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: path.join(unsafePathHarness.runnerTemp, 'cas'),
    });
    expect(unsafePath.status).toBe(1);
    expect(unsafePath.stderr).toContain('must not be inside RUNNER_TEMP');
    expect(readdirSync(unsafePathHarness.runnerTemp).filter((entry) => entry.startsWith('squirmy-testflight.'))).toEqual([]);

    const mismatchHarness = createMockHarness({ podfilePlatform: 'ios' });
    const mismatch = mismatchHarness.run('tvos');
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain('ios/ holds the iOS project');
    expect(mismatchHarness.readLog('security.log')).toBe('');
  });
});
