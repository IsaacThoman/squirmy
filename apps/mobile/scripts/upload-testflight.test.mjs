import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../..');
const SCRIPT_PATH = path.join(SCRIPT_DIR, 'upload-testflight.sh');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/ci.yml');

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

      expect(readdirSync(harness.runnerTemp).filter((entry) => entry.startsWith('squirmy-testflight.'))).toEqual([]);

      expect(result.stdout).toMatch(
        new RegExp(
          `TestFlight timing \\(${expectedPlatform}, success\\): cas=disabled archive=\\d+s export=\\d+s total=\\d+s`,
        ),
      );
      const combinedOutput = `${result.stdout}\n${result.stderr}`;
      for (const secret of harness.secrets) {
        expect(combinedOutput).not.toContain(secret);
      }
    }
  });

  it('enables opt-in LLVM CAS on cold cache miss and warm reuse without weakening crash symbols or signing', () => {
    const harness = createMockHarness({ podfilePlatform: 'ios' });
    // Sibling path with shared string prefix and trailing slash must be accepted and canonicalized.
    const rawCasPath = `${harness.runnerTemp}-cas/`;
    const expectedCasPath = `${realpathSync(harness.runnerTemp)}-cas`;
    expect(existsSync(rawCasPath)).toBe(false);

    const result = harness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: rawCasPath,
      SQUIRMY_XCODE_CAS_LIMIT_SIZE: '1024M',
    });

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(expectedCasPath)).toBe(true);

    const [archiveCall, exportCall] = harness.readLog('xcodebuild.log').trim().split('\n');
    expect(archiveCall).toContain('COMPILATION_CACHE_ENABLE_CACHING=YES');
    expect(archiveCall).toContain(`COMPILATION_CACHE_CAS_PATH=${expectedCasPath}`);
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
    const markerFile = path.join(expectedCasPath, 'cas-marker');
    writeFileSync(markerFile, 'cached-object', 'utf8');
    const warmResult = harness.run('ios', {
      SQUIRMY_XCODE_CAS_PATH: rawCasPath,
      SQUIRMY_XCODE_CAS_LIMIT_SIZE: '2G',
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

    const expectedCas = path.join(realpathSync(harness.root), 'caches', 'cas');
    const xcodeCalls = harness.readLog('xcodebuild.log').trim().split('\n');
    expect(xcodeCalls).toHaveLength(3);
    expect(xcodeCalls[0]).toContain(`COMPILATION_CACHE_CAS_PATH=${expectedCas}`);
    expect(xcodeCalls[1]).toContain(`COMPILATION_CACHE_CAS_PATH=${expectedCas}`);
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

  it('fails on real archive compile errors without blanket retries and still cleans up temporary credentials', () => {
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

  it('enforces strictly positive uppercase CAS limit sizes and rejects lowercase, zero, negative, and malformed values', () => {
    const validLimits = ['512', '512K', '1024M', '2G'];
    for (const limit of validLimits) {
      const harness = createMockHarness({ podfilePlatform: 'ios' });
      const res = harness.run('ios', {
        SQUIRMY_XCODE_CAS_PATH: path.join(harness.root, 'caches', `cas-${limit}`),
        SQUIRMY_XCODE_CAS_LIMIT_SIZE: limit,
      });
      expect(res.status, `expected ${limit} to succeed: ${res.stderr}`).toBe(0);
    }

    // Xcode 27.3 rejects lowercase suffixes such as 1024m; zero/negative/shell tokens must also fail.
    const invalidLimits = ['0', '0K', '0M', '0G', '00M', '1024m', '768k', '1g', '-1M', '1024MB', '1024M;rm -rf /'];
    for (const limit of invalidLimits) {
      const harness = createMockHarness({ podfilePlatform: 'ios' });
      const res = harness.run('ios', {
        SQUIRMY_XCODE_CAS_PATH: path.join(harness.root, 'caches', 'cas'),
        SQUIRMY_XCODE_CAS_LIMIT_SIZE: limit,
      });
      expect(res.status, `expected ${limit} to be rejected`).toBe(1);
      expect(res.stderr).toContain('Invalid SQUIRMY_XCODE_CAS_LIMIT_SIZE');
      expect(harness.readLog('security.log')).toBe('');
      expect(harness.readLog('xcodebuild.log')).toBe('');
    }
  });

  it('canonicalizes CAS and temp paths (symlinks, .., trailing slashes) and rejects overlap in both directions', () => {
    const harness = createMockHarness({ podfilePlatform: 'ios' });

    // Symlink pointing directly to RUNNER_TEMP and dangling symlink pointing into RUNNER_TEMP.
    const symlinkToTemp = path.join(harness.root, 'link-to-temp');
    symlinkSync(harness.runnerTemp, symlinkToTemp);
    const danglingIntoTemp = path.join(harness.root, 'dangling-into-temp');
    symlinkSync(path.join(harness.runnerTemp, 'not-created-yet'), danglingIntoTemp);

    const overlappingPaths = [
      // Exact match and trailing slash
      harness.runnerTemp,
      `${harness.runnerTemp}/`,
      // Inside RUNNER_TEMP directly and via ..
      path.join(harness.runnerTemp, 'cas'),
      path.join(harness.runnerTemp, 'sub', '..', 'cas'),
      path.join(harness.root, 'other', '..', 'runner-temp', 'cas'),
      // Via symlink and dangling symlink
      path.join(symlinkToTemp, 'cas'),
      danglingIntoTemp,
      // Reverse direction: CAS is a parent directory containing RUNNER_TEMP (would sweep signing dir)
      harness.root,
      `${harness.root}/`,
      path.join(harness.runnerTemp, '..'),
      '/',
    ];

    for (const badPath of overlappingPaths) {
      const res = harness.run('ios', {
        SQUIRMY_XCODE_CAS_PATH: badPath,
        SQUIRMY_XCODE_CAS_LIMIT_SIZE: '1024M',
      });
      expect(res.status, `expected overlapping path ${badPath} to be rejected`).toBe(1);
      expect(res.stderr).toContain('must not overlap');
      expect(harness.readLog('security.log')).toBe('');
      expect(harness.readLog('xcodebuild.log')).toBe('');
    }

    const mismatchHarness = createMockHarness({ podfilePlatform: 'ios' });
    const mismatch = mismatchHarness.run('tvos');
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain('ios/ holds the iOS project');
    expect(mismatchHarness.readLog('security.log')).toBe('');
  });
});

describe('ci.yml testflight workflow configuration', () => {
  const workflowText = readFileSync(CI_WORKFLOW_PATH, 'utf8');
  const testflightSection = workflowText.slice(workflowText.indexOf('\n  testflight:'));

  it('defaults TestFlight compiler cache off, bounds writes weekly with watchOS SDK, and keeps Pods exact-only', () => {
    // Opt-in gate defaults to off when repository/environment variable is unset.
    expect(testflightSection).toContain("SQUIRMY_TESTFLIGHT_CAS: ${{ vars.SQUIRMY_TESTFLIGHT_CAS == '1' && '1' || '0' }}");
    expect(testflightSection).toContain("if: env.SQUIRMY_TESTFLIGHT_CAS == '1'");
    expect(testflightSection).toContain("if: env.SQUIRMY_TESTFLIGHT_CAS == '1' && steps.cas_cache.outcome != 'success'");

    // Weekly refresh epoch and watchOS SDK build are included in CAS key; changing source dirs are NOT.
    expect(testflightSection).toContain('cas_epoch=$(date -u +%G-W%V)');
    expect(testflightSection).toContain('xcrun --sdk watchos --show-sdk-build-version');
    expect(testflightSection).toContain('steps.toolchain.outputs.watch_sdk');
    expect(testflightSection).toContain('steps.toolchain.outputs.cas_epoch');
    expect(testflightSection).not.toContain("hashFiles('apps/mobile/modules/**', 'apps/watch/**'");

    // Exact-only Pods cache includes module podspecs and omits restore-keys.
    const podsRestoreStart = testflightSection.indexOf('- name: Restore CocoaPods and React Native cache');
    const podsRestoreEnd = testflightSection.indexOf('- name: Clean partial CocoaPods cache on restore error');
    const podsRestoreBlock = testflightSection.slice(podsRestoreStart, podsRestoreEnd);
    expect(podsRestoreBlock).toContain("'apps/mobile/modules/**/*.podspec'");
    expect(podsRestoreBlock).not.toContain('restore-keys:');

    // Uppercase limits and explicit ::warning:: annotations when saves are skipped.
    expect(testflightSection).toContain('cas_limit: 1024M');
    expect(testflightSection).toContain('cas_limit: 768M');
    expect(testflightSection).toContain('::warning::Skipping TestFlight CocoaPods+RN cache save:');
    expect(testflightSection).toContain('::warning::Skipping TestFlight Xcode CAS cache save');
  });

  it('emits explicit warnings and sets save=false when measured cache directories are missing, empty, or over threshold', () => {
    const tempHome = makeTempDir();
    const ghOutput = path.join(tempHome, 'github-output');

    const runSizeGuard = (maxKb) =>
      spawnSync(
        'bash',
        [
          '-euo',
          'pipefail',
          '-c',
          `
cas_kb=0
if [ -d "$HOME/Library/Caches/squirmy-testflight-cas" ]; then
  cas_kb=$(du -sk "$HOME/Library/Caches/squirmy-testflight-cas" 2>/dev/null | awk '{print $1}' || true)
  cas_kb=\${cas_kb:-0}
fi
cas_mb=$((cas_kb / 1024))
max_kb=${maxKb}
max_mb=$((max_kb / 1024))
if [ "$cas_kb" -gt 0 ] && [ "$cas_kb" -le "$max_kb" ]; then
  echo "save=true" >> "$GITHUB_OUTPUT"
else
  echo "::warning::Skipping TestFlight Xcode CAS cache save (iOS): measured \${cas_mb} MB (\${cas_kb} KB; allowed: 1 KB..\${max_mb} MB; COMPILATION_CACHE_LIMIT_SIZE=1024M is advisory)."
  echo "save=false" >> "$GITHUB_OUTPUT"
fi
`,
        ],
        {
          env: { ...process.env, HOME: tempHome, GITHUB_OUTPUT: ghOutput },
          encoding: 'utf8',
        },
      );

    // 1. Missing directory -> fail-open warning, save=false, exit 0.
    writeFileSync(ghOutput, '', 'utf8');
    const missingRes = runSizeGuard(1258291);
    expect(missingRes.status, missingRes.stderr).toBe(0);
    expect(missingRes.stdout).toContain('::warning::Skipping TestFlight Xcode CAS cache save');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=false');

    // 2. Non-empty directory within guard -> save=true, no warning.
    const casDir = path.join(tempHome, 'Library', 'Caches', 'squirmy-testflight-cas');
    mkdirSync(casDir, { recursive: true });
    writeFileSync(path.join(casDir, 'obj.o'), Buffer.alloc(16 * 1024, 1));
    writeFileSync(ghOutput, '', 'utf8');
    const okRes = runSizeGuard(1258291);
    expect(okRes.status, okRes.stderr).toBe(0);
    expect(okRes.stdout).not.toContain('::warning::');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=true');

    // 3. Directory exceeding threshold -> explicit warning with actual du size, save=false, exit 0.
    writeFileSync(ghOutput, '', 'utf8');
    const overRes = runSizeGuard(1);
    expect(overRes.status, overRes.stderr).toBe(0);
    expect(overRes.stdout).toContain('::warning::Skipping TestFlight Xcode CAS cache save');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=false');
  });

  it('resolves watchOS SDK only for Watch-enabled iOS builds and handles partial/missing Pods cache dirs safely', () => {
    const root = makeTempDir();
    const binDir = path.join(root, 'bin');
    const ghOutput = path.join(root, 'gh-out');
    mkdirSync(binDir, { recursive: true });

    writeExecutable(
      path.join(binDir, 'xcodebuild'),
      `#!/usr/bin/env bash
echo "Xcode 27.3"
echo "Build version 27C123"
`,
    );
    writeExecutable(
      path.join(binDir, 'xcrun'),
      `#!/usr/bin/env bash
if [[ "$2" == "watchos" ]]; then echo "27W456"; else echo "27I789"; fi
`,
    );

    const runToolchain = (platform, watchFlag, casOptIn) => {
      writeFileSync(ghOutput, '', 'utf8');
      return spawnSync(
        'bash',
        [
          '-euo',
          'pipefail',
          '-c',
          `
xcode=$(xcodebuild -version | awk 'NR==1{v=$2} NR==2{b=$3} END{print v "-" b}')
sdk=$(xcrun --sdk "${platform === 'tvos' ? 'appletvos' : 'iphoneos'}" --show-sdk-build-version)
watch_sdk=none
if [[ "${platform}" == "ios" && "\${SQUIRMY_IOS_WATCH:-0}" == "1" ]]; then
  watch_sdk=$(xcrun --sdk watchos --show-sdk-build-version)
fi
cas_epoch=$(date -u +%G-W%V)
{
  echo "xcode=$xcode"
  echo "sdk=$sdk"
  echo "watch_sdk=$watch_sdk"
  echo "cas_epoch=$cas_epoch"
} >> "$GITHUB_OUTPUT"
`,
        ],
        {
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
            GITHUB_OUTPUT: ghOutput,
            SQUIRMY_IOS_WATCH: watchFlag,
            SQUIRMY_TESTFLIGHT_CAS: casOptIn,
          },
          encoding: 'utf8',
        },
      );
    };

    const iosNoWatch = runToolchain('ios', '0', '0');
    expect(iosNoWatch.status, iosNoWatch.stderr).toBe(0);
    const outNoWatch = readFileSync(ghOutput, 'utf8');
    expect(outNoWatch).toContain('xcode=27.3-27C123');
    expect(outNoWatch).toContain('sdk=27I789');
    expect(outNoWatch).toContain('watch_sdk=none');
    expect(outNoWatch).toMatch(/cas_epoch=\d{4}-W\d{2}/);

    const iosWithWatch = runToolchain('ios', '1', '1');
    expect(iosWithWatch.status, iosWithWatch.stderr).toBe(0);
    expect(readFileSync(ghOutput, 'utf8')).toContain('watch_sdk=27W456');

    const tvosWithWatch = runToolchain('tvos', '1', '1');
    expect(tvosWithWatch.status, tvosWithWatch.stderr).toBe(0);
    expect(readFileSync(ghOutput, 'utf8')).toContain('watch_sdk=none');

    // Partial Pods directories (only 1 of 3 exists) must not fail under set -eo pipefail.
    const fakeHome = path.join(root, 'home');
    mkdirSync(path.join(fakeHome, 'Library', 'Caches', 'CocoaPods'), { recursive: true });
    writeFileSync(path.join(fakeHome, 'Library', 'Caches', 'CocoaPods', 'pod.tar'), Buffer.alloc(16 * 1024, 1));
    writeFileSync(ghOutput, '', 'utf8');
    const partialPods = spawnSync(
      'bash',
      [
        '-euo',
        'pipefail',
        '-c',
        `
pods_kb=0
for dir in "$HOME/Library/Caches/ReactNative" "$HOME/Library/Caches/CocoaPods" "$HOME/.cocoapods/repos"; do
  if [ -d "$dir" ]; then
    dir_kb=$(du -sk "$dir" 2>/dev/null | awk '{print $1}' || true)
    pods_kb=$((pods_kb + \${dir_kb:-0}))
  fi
done
if [ "$pods_kb" -gt 0 ] && [ "$pods_kb" -le 1258291 ]; then
  echo "save=true" >> "$GITHUB_OUTPUT"
else
  echo "::warning::Skipping TestFlight CocoaPods+RN cache save"
  echo "save=false" >> "$GITHUB_OUTPUT"
fi
`,
      ],
      {
        env: { ...process.env, HOME: fakeHome, GITHUB_OUTPUT: ghOutput },
        encoding: 'utf8',
      },
    );
    expect(partialPods.status, partialPods.stderr).toBe(0);
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=true');
  });
});
