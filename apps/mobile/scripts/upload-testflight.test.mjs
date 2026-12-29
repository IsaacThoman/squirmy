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
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../..');
const SCRIPT_PATH = path.join(SCRIPT_DIR, 'upload-testflight.sh');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/ci.yml');
const SETUP_NODE_ACTION_PATH = path.join(REPO_ROOT, '.github/actions/setup-node/action.yml');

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
 * Isolated mock harness so tests never touch host Keychains, real xcodebuild,
 * real certificates, Apple APIs, or the host's $HOME/Library.
 */
function createMockHarness(options = {}) {
  const {
    podfilePlatform = 'ios',
    xcodebuildBehavior = 'success',
    missingProfileUuid = '11111111-2222-3333-4444-555555555555',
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

  writeExecutable(
    path.join(binDir, 'security'),
    `#!/usr/bin/env bash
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
    `#!/usr/bin/env bash
echo "mock"
`,
  );

  const plistBuddyPath = path.join(binDir, 'PlistBuddy');
  writeExecutable(
    plistBuddyPath,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'plistbuddy.log'))}
touch "\${@: -1}"
`,
  );

  const attemptFile = path.join(logDir, 'attempts');
  writeExecutable(
    path.join(binDir, 'xcodebuild'),
    `#!/usr/bin/env bash
set -euo pipefail
printf 'CALL: %s\\n' "$*" >> ${JSON.stringify(path.join(logDir, 'xcodebuild.log'))}
for arg in "$@"; do
  if [[ "$arg" == "-exportArchive" ]]; then
    [[ ${JSON.stringify(xcodebuildBehavior)} == "export-fail" ]] && exit 1
    exit 0
  fi
done
count=$(( $(cat ${JSON.stringify(attemptFile)} 2>/dev/null || echo 0) + 1 ))
printf '%s' "$count" > ${JSON.stringify(attemptFile)}
case ${JSON.stringify(xcodebuildBehavior)} in
  success|export-fail) exit 0 ;;
  archive-fail) echo "error: mock compile error" >&2; exit 1 ;;
  retry-success)
    if [[ "$count" -eq 1 ]]; then
      echo "error: Build input file cannot be found: '/Profiles/${missingProfileUuid}.mobileprovision'"
      exit 1
    fi
    exit 0
    ;;
  *) exit 2 ;;
esac
`,
  );

  const secrets = [
    'MOCK-PRIVATE-KEY-DO-NOT-PRINT-12345',
    'MOCK-P12-PASSWORD-DO-NOT-PRINT-67890',
    Buffer.from('MOCK-PKCS12-BYTES').toString('base64'),
  ];

  const env = {
    ...process.env,
    HOME: fakeHome,
    RUNNER_TEMP: runnerTemp,
    PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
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

  const run = (platform = 'ios') => spawnSync('bash', [SCRIPT_PATH, platform], { cwd: workDir, env, encoding: 'utf8' });
  const readLog = (name) => {
    const file = path.join(logDir, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };

  return { runnerTemp, run, readLog, secrets };
}

describe('upload-testflight.sh', () => {
  it('preserves iOS and tvOS archiving, signing, symbols, timing output, and cleanup', () => {
    for (const [arg, expectedPlatform] of [
      ['ios', 'iOS'],
      ['tvos', 'tvOS'],
    ]) {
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
        new RegExp(`TestFlight timing \\(${expectedPlatform}, success\\): archive=\\d+s export=\\d+s total=\\d+s`),
      );
      for (const secret of h.secrets) {
        expect(`${res.stdout}\n${res.stderr}`).not.toContain(secret);
      }
    }
  });

  it('preserves Watch missing-profile retry and fails without blanket retries on real errors', () => {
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
      /TestFlight timing \(iOS, success\): archive=\d+s profile_fetch=\d+s retry=\d+s export=\d+s total=\d+s/,
    );

    const archiveFail = createMockHarness({ xcodebuildBehavior: 'archive-fail' });
    const failRes = archiveFail.run('ios');
    expect(failRes.status).toBe(1);
    expect(archiveFail.readLog('xcodebuild.log').trim().split('\n')).toHaveLength(1);
    expect(archiveFail.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(archiveFail.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
    expect(failRes.stdout).toMatch(/TestFlight timing \(iOS, archive-failed\): archive=\d+s total=\d+s/);

    const exportFail = createMockHarness({ xcodebuildBehavior: 'export-fail' });
    expect(exportFail.run('ios').status).toBe(1);
    expect(exportFail.readLog('security.log')).toContain('delete-keychain');
    expect(readdirSync(exportFail.runnerTemp).filter((e) => e.startsWith('squirmy-testflight.'))).toEqual([]);
  });
});

describe('ci.yml testflight workflow & setup-node integration', () => {
  const workflow = parseYaml(readFileSync(CI_WORKFLOW_PATH, 'utf8'));
  const setupNodeAction = parseYaml(readFileSync(SETUP_NODE_ACTION_PATH, 'utf8'));
  const testflightSteps = workflow.jobs.testflight.steps;

  it('reuses setup-node with valid inputs, removes CAS, and saves exact-only Pods cache before signing', () => {
    const setupStep = testflightSteps.find((s) => s.uses === './.github/actions/setup-node');
    expect(setupStep).toBeDefined();
    expect(setupStep.with).toEqual({
      'skip-electron-download': 'true',
      'install-args': '--prefer-offline',
    });

    // Verify setup-node composite action declares both inputs and defaults node_modules cache off.
    expect(setupNodeAction.inputs['skip-electron-download']).toBeDefined();
    expect(setupNodeAction.inputs['install-args']).toBeDefined();
    expect(setupNodeAction.inputs['cache-node-modules'].default).toBe('false');

    // Execute the actual setup-node install step script with a stub npm to verify flags & env.
    const installStep = setupNodeAction.runs.steps.find((s) => s.name === 'Install dependencies');
    const tmp = makeTempDir();
    const binDir = path.join(tmp, 'bin');
    const npmLog = path.join(tmp, 'npm.log');
    mkdirSync(binDir, { recursive: true });
    writeExecutable(
      path.join(binDir, 'npm'),
      `#!/usr/bin/env bash
printf 'ELECTRON_SKIP=%s ARGS=%s\\n' "\${ELECTRON_SKIP_BINARY_DOWNLOAD:-}" "$*" > ${JSON.stringify(npmLog)}
`,
    );
    const installRes = spawnSync('bash', ['-c', installStep.run], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        INSTALL_ARGS: setupStep.with['install-args'],
        IGNORE_SCRIPTS: 'false',
        REBUILD_PACKAGES: '',
        SKIP_ELECTRON_DOWNLOAD: setupStep.with['skip-electron-download'],
      },
      encoding: 'utf8',
    });
    expect(installRes.status, installRes.stderr).toBe(0);
    expect(readFileSync(npmLog, 'utf8').trim()).toBe('ELECTRON_SKIP=1 ARGS=clean-install --no-audit --no-fund --prefer-offline');

    // No compiler cache / CAS steps or env remain in testflight.
    expect(JSON.stringify(workflow.jobs.testflight)).not.toMatch(/CAS|COMPILATION_CACHE|cas_epoch|watch_sdk/);

    // Exact-only Pods restore + pre-signing single-writer size guard and save.
    const restoreIdx = testflightSteps.findIndex((s) => s.id === 'pods_cache');
    const prebuildIdx = testflightSteps.findIndex((s) => s.name.startsWith('Generate the native'));
    const sizeIdx = testflightSteps.findIndex((s) => s.id === 'pods_size');
    const saveIdx = testflightSteps.findIndex((s) => s.name === 'Save CocoaPods and React Native cache');
    const archiveIdx = testflightSteps.findIndex((s) => s.name === 'Archive and upload to TestFlight');

    expect(restoreIdx).toBeGreaterThan(-1);
    expect(restoreIdx).toBeLessThan(prebuildIdx);
    expect(prebuildIdx).toBeLessThan(sizeIdx);
    expect(sizeIdx).toBeLessThan(saveIdx);
    expect(saveIdx).toBeLessThan(archiveIdx);

    const restoreStep = testflightSteps[restoreIdx];
    expect(restoreStep['continue-on-error']).toBe(true);
    expect(restoreStep['timeout-minutes']).toBe(5);
    expect(restoreStep.with['restore-keys']).toBeUndefined();
    expect(restoreStep.with.key).toContain("'apps/mobile/modules/**/*.podspec'");

    const sizeStep = testflightSteps[sizeIdx];
    const saveStep = testflightSteps[saveIdx];
    expect(sizeStep['continue-on-error']).toBe(true);
    expect(sizeStep.if).toContain("matrix.platform == 'ios'");
    expect(saveStep['continue-on-error']).toBe(true);
    expect(saveStep['timeout-minutes']).toBe(5);
    expect(saveStep.if).toContain("matrix.platform == 'ios'");
  });

  it('executes the actual ci.yml Pods size-guard script across missing, partial, and over-limit states', () => {
    const sizeStep = testflightSteps.find((s) => s.id === 'pods_size');
    const fakeHome = makeTempDir();
    const ghOutput = path.join(fakeHome, 'github-output');

    const runActualGuard = (extraEnv = {}) => {
      writeFileSync(ghOutput, '', 'utf8');
      return spawnSync('bash', ['-eo', 'pipefail', '-c', sizeStep.run], {
        env: { ...process.env, HOME: fakeHome, GITHUB_OUTPUT: ghOutput, ...extraEnv },
        encoding: 'utf8',
      });
    };

    // Missing directories -> nonfatal, warning emitted, save=false.
    const missing = runActualGuard();
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stdout).toContain('::warning::Skipping TestFlight CocoaPods+RN cache save:');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=false');

    // Partial directories (1 of 3 exists, within bound) -> nonfatal, save=true, no warning.
    mkdirSync(path.join(fakeHome, 'Library', 'Caches', 'CocoaPods'), { recursive: true });
    writeFileSync(path.join(fakeHome, 'Library', 'Caches', 'CocoaPods', 'pod.tar'), Buffer.alloc(16 * 1024, 1));
    const partial = runActualGuard();
    expect(partial.status, partial.stderr).toBe(0);
    expect(partial.stdout).not.toContain('::warning::');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=true');

    // Over threshold -> nonfatal, explicit warning with actual measured size, save=false.
    const over = runActualGuard({ PODS_CACHE_MAX_KB: '1' });
    expect(over.status, over.stderr).toBe(0);
    expect(over.stdout).toContain('::warning::Skipping TestFlight CocoaPods+RN cache save:');
    expect(readFileSync(ghOutput, 'utf8')).toContain('save=false');
  });
});
