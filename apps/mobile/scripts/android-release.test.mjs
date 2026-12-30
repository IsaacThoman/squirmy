import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { androidVersionCode } from './android-version.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.resolve(scripts, '..');
const workflows = path.resolve(mobile, '../../.github/workflows');
const newest = (folder) => existsSync(folder)
  ? readdirSync(folder).filter(name => /\d/.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  : undefined;

describe('Android version code', () => {
  it('rises with every kind of release', () => {
    const codes = ['0.97.4', '0.98.0', '0.99.0', '0.99.1', '0.100.0', '1.0.0', '1.0.1', '2.0.0'].map(androidVersionCode);
    expect(codes).toEqual([97004, 98000, 99000, 99001, 100000, 1000000, 1000001, 2000000]);
  });

  it.each(['', undefined, '1.2', 'v1.2.3', '1.2.3-beta.1', '0.0.0', '1.1000.0', '1.0.1000', '2101.0.0'])('refuses %s', (version) => {
    expect(() => androidVersionCode(version)).toThrow();
  });
});

describe('Android app config', () => {
  afterEach(() => vi.unstubAllEnvs());
  const load = () => {
    const require = createRequire(import.meta.url);
    return require('../app.config.js')({ config: JSON.parse(readFileSync(path.join(mobile, 'app.json'), 'utf8')).expo });
  };

  it('takes the release version and code from the environment', () => {
    vi.stubEnv('SQUIRMY_ANDROID_VERSION', '0.99.1');
    vi.stubEnv('SQUIRMY_ANDROID_VERSION_CODE', '99001');
    const config = load();
    expect(config.version).toBe('0.99.1');
    expect(config.android.versionCode).toBe(99001);
    expect(config.android.package).toBe('com.isaacthoman.squirmy');
  });

  it('keeps its own version without them', () => {
    const config = load();
    expect(config.version).toBe('1.0.0');
    expect(config.android.versionCode).toBe(1);
  });
});

describe('Android release workflow', () => {
  const android = parseYaml(readFileSync(path.join(workflows, 'android.yml'), 'utf8'));
  const run = (env) => {
    const folder = mkdtempSync(path.join(tmpdir(), 'squirmy-android-key-'));
    try {
      const output = path.join(folder, 'output');
      writeFileSync(output, '');
      const step = android.jobs.signing.steps.find(({ id }) => id === 'key');
      const result = spawnSync('bash', ['-c', step.run], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: path.join(folder, 'summary'), RELEASE_VERSION: '', KEYSTORE: '', PASSWORD: '', ...env },
      });
      return { status: result.status, stdout: result.stdout, output: readFileSync(output, 'utf8').trim() };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it.skipIf(process.platform === 'win32')('skips a release without a key, fails on half a key and builds with one', () => {
    const skipped = run({ RELEASE_VERSION: '1.2.3' });
    expect(skipped).toMatchObject({ status: 0, output: 'build=false' });
    expect(skipped.stdout).toContain('::warning');
    expect(run({ RELEASE_VERSION: '1.2.3', KEYSTORE: 'a' })).toMatchObject({ status: 1, output: '' });
    expect(run({ RELEASE_VERSION: '1.2.3', PASSWORD: 'a' })).toMatchObject({ status: 1, output: '' });
    expect(run({ RELEASE_VERSION: '1.2.3', KEYSTORE: 'a', PASSWORD: 'a' })).toMatchObject({ status: 0, output: 'build=true' });
    expect(run({})).toMatchObject({ status: 0, output: 'build=true' });
  });

  it('gives the release key to the signing step only, and uploads nothing from pull requests', () => {
    const { build, publish } = android.jobs;
    const withKey = build.steps.filter(step => JSON.stringify(step).includes('secrets.'));
    expect(withKey.map(({ name }) => name)).toEqual(['Sign with the release key']);
    expect(withKey[0].if).toBe("inputs.version != ''");
    expect(build.steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact')).if).toBe("inputs.version != ''");
    expect(publish.if).toContain("inputs.version != ''");
    expect(android.permissions).toEqual({ contents: 'read' });
  });
});

const androidHome = process.env.ANDROID_HOME;
const buildTools = androidHome && newest(path.join(androidHome, 'build-tools'));
const java = spawnSync('java', ['-version']).status === 0;
const platform = androidHome && newest(path.join(androidHome, 'platforms'));

// Signs a tiny real APK with the Android SDK's own tools. Needs ANDROID_HOME and Java, which the Linux runners have.
describe.skipIf(!java || !buildTools || !platform || process.platform === 'win32')('sign-android-apk.sh', () => {
  const password = 'throwaway-password';
  let folder;
  let apk;

  const keystore = (name, { alias = 'squirmy', owner = 'CN=Squirmy test' } = {}) => {
    const file = path.join(folder, `${name}.p12`);
    execFileSync('keytool', ['-genkeypair', '-storetype', 'PKCS12', '-keystore', file, '-alias', alias, '-keyalg', 'RSA',
      '-keysize', '2048', '-validity', '1', '-dname', owner, '-storepass', password], { stdio: 'pipe' });
    return readFileSync(file).toString('base64');
  };
  const sign = (name, env) => {
    const signed = path.join(folder, `${name}.apk`);
    const result = spawnSync('bash', [path.join(scripts, 'sign-android-apk.sh'), apk, signed], {
      encoding: 'utf8',
      env: { ...process.env, SQUIRMY_ANDROID_VERSION: '1.2.3', SQUIRMY_ANDROID_VERSION_CODE: '1002003',
        ANDROID_SIGNING_KEYSTORE_PASSWORD: password, ...env },
    });
    return { ...result, exists: existsSync(signed) };
  };

  beforeAll(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'squirmy-android-sign-'));
    const source = path.join(folder, 'source');
    mkdirSync(source);
    const manifest = path.join(source, 'AndroidManifest.xml');
    writeFileSync(manifest, '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.isaacthoman.squirmy"><application android:hasCode="false" /></manifest>');
    apk = path.join(folder, 'built.apk');
    execFileSync(path.join(androidHome, 'build-tools', buildTools, 'aapt2'), ['link', '-o', apk, '--manifest', manifest,
      '-I', path.join(androidHome, 'platforms', platform, 'android.jar'), '--min-sdk-version', '24', '--target-sdk-version', '36',
      '--version-code', '1002003', '--version-name', '1.2.3']);
  }, 30_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it('signs with the release key', () => {
    const result = sign('good', { ANDROID_SIGNING_KEYSTORE_BASE64: keystore('good') });
    expect(result.status, result.stderr).toBe(0);
    expect(result.exists).toBe(true);
    expect(result.stdout).toMatch(/Signing certificate SHA-256: [0-9a-f]{64}/);
    expect(result.stdout + result.stderr).not.toContain(password);
  }, 30_000);

  it('refuses a debug key', () => {
    const result = sign('debug', { ANDROID_SIGNING_KEYSTORE_BASE64: keystore('debug', { owner: 'CN=Android Debug,O=Android,C=US' }) });
    expect(result).toMatchObject({ status: 1, exists: false });
    expect(result.stderr).toContain('debug key');
  }, 30_000);

  it('refuses a missing key, a wrong password, another alias and another version', () => {
    const good = keystore('again');
    for (const [name, env, message] of [
      ['missing', { ANDROID_SIGNING_KEYSTORE_BASE64: '' }, 'ANDROID_SIGNING_KEYSTORE_BASE64 is not set'],
      ['password', { ANDROID_SIGNING_KEYSTORE_BASE64: good, ANDROID_SIGNING_KEYSTORE_PASSWORD: 'not-the-password' }, 'Could not open'],
      ['alias', { ANDROID_SIGNING_KEYSTORE_BASE64: keystore('alias', { alias: 'other' }) }, 'Could not open'],
      ['version', { ANDROID_SIGNING_KEYSTORE_BASE64: good, SQUIRMY_ANDROID_VERSION_CODE: '1002004' }, "versionCode='1002003'"],
    ]) {
      const result = sign(name, env);
      expect(result, name).toMatchObject({ status: 1, exists: false });
      expect(result.stderr, name).toContain(message);
    }
  }, 60_000);
});
