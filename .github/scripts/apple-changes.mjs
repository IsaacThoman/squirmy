#!/usr/bin/env node
// Conservative path router for .github/workflows/apple.yml.
//
// Determines which Apple CI jobs (`iOS launch check`, `tvOS launch check`,
// `Audio engine tests`, `Watch & Clip tests`) can be affected by a pull request's
// diff. Paths are skipped only when provably irrelevant to a job; any unknown,
// ambiguous, empty, or unreadable input fails open and runs all four jobs.

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ALL_JOBS = Object.freeze({
  ios: true,
  tvos: true,
  audio_engine: true,
  watch_kit: true,
});

const NO_JOBS = Object.freeze({
  ios: false,
  tvos: false,
  audio_engine: false,
  watch_kit: false,
});

const IOS_MATRIX_ENTRY = Object.freeze({
  name: 'iOS',
  platform: 'iOS',
  sdk: 'iphonesimulator',
  tv: '0',
});

const TVOS_MATRIX_ENTRY = Object.freeze({
  name: 'tvOS',
  platform: 'tvOS',
  sdk: 'appletvsimulator',
  tv: '1',
});

// Verified against apps/mobile/modules/*/*.podspec, expo-module.config.json,
// apps/mobile/app.config.js, and CI pod install logs.
const IOS_ONLY_MODULES = new Set([
  'app-clip',
  'app-intents',
  'carplay',
  'scroll-edges',
  'watch',
]);

const TVOS_ONLY_MODULES = new Set([
  'tv-artwork',
  'tv-discovery',
  'tv-menu',
  'tv-search',
]);

const SHARED_APPLE_MODULES = new Set([
  'audio-engine',
  'bench',
  'folders',
  'lists',
  'menus',
  'now-playing',
  'passkeys',
  'websocket',
]);

// Top-level directories outside the Apple native build (already excluded from
// apple.yml `on.pull_request.paths` and verified by ci.yml / relay.yml / docs).
const NON_APPLE_TOP_LEVEL_PREFIXES = [
  'apps/server/',
  'apps/web/',
  'apps/desktop/',
  'apps/speaker/',
  'apps/tray/',
  'apps/relay/',
  'packages/',
  'adapters/',
  'docs/',
  'packaging/',
  'site/',
  'scripts/',
  '.github/actions/',
];

const NON_APPLE_EXACT_FILES = new Set([
  'AGENTS.md',
  'README.md',
  'LICENSE',
  'compose.yaml',
  'Dockerfile',
  'Dockerfile.site',
  'Dockerfile.site.dockerignore',
  '.dockerignore',
  '.gitignore',
  '.oxlintrc.json',
  'release.config.mjs',
  'tsconfig.json',
  'apps/mobile/tsconfig.json',
  'apps/mobile/vitest.config.mjs',
  '.github/workflows/ci.yml',
  '.github/workflows/desktop.yml',
  '.github/workflows/docs-pages.yml',
  '.github/workflows/relay.yml',
  '.github/scripts/setup-audio-tools.sh',
  '.github/scripts/setup-windows-signing.ps1',
  'apps/mobile/assets/adaptive-icon.png',
  'apps/mobile/assets/adaptive-icon-monochrome.png',
]);

// Subpaths inside a single-platform native module that are strictly native/plugin
// assets or configuration (never imported by cross-platform JS/TS bundles).
const SINGLE_PLATFORM_NATIVE_PREFIXES = [
  'ios/',
  'app/',
  'intents/',
  'shared/',
  'widgets/',
  'plugin/',
];

const SINGLE_PLATFORM_NATIVE_EXACT = new Set([
  'app.plugin.js',
  'Package.swift',
]);

const SINGLE_PLATFORM_NATIVE_EXT = /\.(?:swift|m|mm|h|c|cpp|plist|entitlements|xcprivacy|storyboard|xib)$/;

function isAutolinkingManifest(sub) {
  return sub === 'expo-module.config.json' || sub.endsWith('.podspec');
}

function isSinglePlatformNativeModuleSubpath(sub) {
  return (
    SINGLE_PLATFORM_NATIVE_EXACT.has(sub) ||
    SINGLE_PLATFORM_NATIVE_PREFIXES.some((prefix) => sub.startsWith(prefix)) ||
    SINGLE_PLATFORM_NATIVE_EXT.test(sub)
  );
}

function isModuleJsSource(sub) {
  return /\.(?:ts|tsx|js|mjs|cjs)$/.test(sub);
}

const SHARED_APPLE_EXACT_FILES = new Set([
  'package.json',
  'package-lock.json',
  'apps/mobile/app.config.js',
  'apps/mobile/app.json',
  'apps/mobile/index.ts',
  'apps/mobile/metro.config.js',
  'apps/mobile/package.json',
  'apps/mobile/src/player/engine/launchCheck.ts',
  'apps/mobile/modules/apple-target.js',
  '.github/scripts/launch-check.sh',
]);

const IOS_ONLY_EXACT_FILES = new Set([
  '.github/scripts/check-clip-privacy.sh',
  '.github/scripts/strip-app-clip-target.sh',
]);

const WORKFLOW_SELF_FILES = new Set([
  '.github/workflows/apple.yml',
  '.github/scripts/apple-changes.mjs',
  '.github/scripts/apple-changes.test.mjs',
]);

/**
 * Parses `git diff --name-status -z` output into status entries.
 * Rename (`R...`) and copy (`C...`) records carry both old and new paths so
 * callers evaluate both sides.
 *
 * @param {string} raw
 * @returns {Array<{ status: string, paths: string[] }>}
 */
export function parseNameStatusZ(raw) {
  if (!raw) return [];
  const tokens = raw.split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop();
  }
  const entries = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i++];
    if (!status) continue;
    const code = status[0];
    if (code === 'R' || code === 'C') {
      const from = tokens[i++];
      const to = tokens[i++];
      if (!from || !to) {
        throw new Error(`Malformed rename/copy record in git diff: ${status}`);
      }
      entries.push({ status, paths: [from, to] });
    } else {
      const filePath = tokens[i++];
      if (!filePath) {
        throw new Error(`Malformed status record in git diff: ${status}`);
      }
      entries.push({ status, paths: [filePath] });
    }
  }
  return entries;
}

/**
 * Classifies a single repository-relative path into affected Apple CI jobs.
 * Any unrecognized path fails open to all four jobs.
 *
 * @param {string} rawPath
 * @returns {{ ios: boolean, tvos: boolean, audio_engine: boolean, watch_kit: boolean, reason: string }}
 */
export function classifyPath(rawPath) {
  const filePath = String(rawPath || '').replace(/^\.\//, '');
  if (!filePath) {
    return { ...ALL_JOBS, reason: 'empty-path-fallback' };
  }

  if (WORKFLOW_SELF_FILES.has(filePath)) {
    return { ...ALL_JOBS, reason: 'apple-workflow-or-router' };
  }

  // Pure Markdown docs are never compiled into any Apple target or Swift package.
  if (filePath.endsWith('.md')) {
    return { ...NO_JOBS, reason: 'markdown-doc' };
  }

  if (NON_APPLE_EXACT_FILES.has(filePath)) {
    return { ...NO_JOBS, reason: 'non-apple-file' };
  }

  if (NON_APPLE_TOP_LEVEL_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
    return { ...NO_JOBS, reason: 'non-apple-workspace' };
  }

  if (IOS_ONLY_EXACT_FILES.has(filePath)) {
    return { ios: true, tvos: false, audio_engine: false, watch_kit: false, reason: 'ios-only-script' };
  }

  if (SHARED_APPLE_EXACT_FILES.has(filePath) || filePath.startsWith('patches/')) {
    return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: 'shared-apple-config-or-deps' };
  }

  // apps/watch/** (iOS-embedded watchOS app + SquirmyKit Swift package)
  if (filePath.startsWith('apps/watch/')) {
    if (filePath.startsWith('apps/watch/UITests/')) {
      return { ...NO_JOBS, reason: 'watch-uitests-not-embedded' };
    }
    if (filePath.startsWith('apps/watch/SquirmyKit/')) {
      return { ios: true, tvos: false, audio_engine: false, watch_kit: true, reason: 'watch-squirmykit' };
    }
    return { ios: true, tvos: false, audio_engine: false, watch_kit: false, reason: 'watch-ios-embedded' };
  }

  // apps/clip/** (iOS-only App Clip + Listen Together remote Swift package + static bridge)
  if (filePath.startsWith('apps/clip/')) {
    if (filePath.startsWith('apps/clip/bridge/')) {
      return { ...NO_JOBS, reason: 'clip-static-bridge' };
    }
    return { ios: true, tvos: false, audio_engine: false, watch_kit: true, reason: 'clip-ios-and-remote' };
  }

  // apps/mobile/assets/**
  if (filePath.startsWith('apps/mobile/assets/')) {
    if (filePath.startsWith('apps/mobile/assets/tv/')) {
      return { ios: false, tvos: true, audio_engine: false, watch_kit: false, reason: 'tv-only-assets' };
    }
    return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: 'shared-mobile-assets' };
  }

  // apps/mobile/modules/**
  if (filePath.startsWith('apps/mobile/modules/')) {
    const rest = filePath.slice('apps/mobile/modules/'.length);
    const slash = rest.indexOf('/');
    if (slash === -1) {
      // Unknown root file inside apps/mobile/modules/ (apple-target.js already matched above).
      return { ...ALL_JOBS, reason: 'unknown-modules-root-file-fallback' };
    }
    const mod = rest.slice(0, slash);
    const sub = rest.slice(slash + 1);

    // JS/TS Vitest tests inside module folders run in ci.yml, never in Apple native builds.
    if (/\.test\.(?:ts|tsx|js|mjs|cjs)$/.test(sub)) {
      return { ...NO_JOBS, reason: 'module-js-unit-test' };
    }

    // Android-only native sources inside any module (Kotlin/Java/Gradle).
    if (sub.startsWith('android/')) {
      return { ...NO_JOBS, reason: 'android-only-module-source' };
    }

    if (IOS_ONLY_MODULES.has(mod)) {
      if (isAutolinkingManifest(sub)) {
        // expo-modules-autolinking reads every module's expo-module.config.json and .podspec
        // during both iOS and tvOS pod install, so platform-list edits must validate both apps.
        return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: `shared-autolinking-manifest:${mod}` };
      }
      if (isSinglePlatformNativeModuleSubpath(sub)) {
        return { ios: true, tvos: false, audio_engine: false, watch_kit: false, reason: `ios-only-module:${mod}` };
      }
      if (isModuleJsSource(sub)) {
        // Cross-platform JS/TS entrypoints (e.g. app-intents/index.ts imported by AccountProvider
        // -> TvRoot) are bundled into both iOS and tvOS apps.
        return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: `shared-module-js:${mod}` };
      }
      return { ...ALL_JOBS, reason: `unknown-module-file-fallback:${mod}/${sub}` };
    }

    if (TVOS_ONLY_MODULES.has(mod)) {
      if (isAutolinkingManifest(sub)) {
        return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: `shared-autolinking-manifest:${mod}` };
      }
      if (isSinglePlatformNativeModuleSubpath(sub)) {
        return { ios: false, tvos: true, audio_engine: false, watch_kit: false, reason: `tvos-only-module:${mod}` };
      }
      if (isModuleJsSource(sub)) {
        return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: `shared-module-js:${mod}` };
      }
      return { ...ALL_JOBS, reason: `unknown-module-file-fallback:${mod}/${sub}` };
    }

    if (mod === 'audio-engine') {
      if (sub.startsWith('core/')) {
        return { ios: true, tvos: true, audio_engine: true, watch_kit: false, reason: 'audio-engine-core' };
      }
      return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: 'audio-engine-apple-wrapper' };
    }

    if (SHARED_APPLE_MODULES.has(mod)) {
      return { ios: true, tvos: true, audio_engine: false, watch_kit: false, reason: `shared-apple-module:${mod}` };
    }

    // New or unrecognized module directory: fail open conservatively.
    return { ...ALL_JOBS, reason: `unknown-module-fallback:${mod}` };
  }

  // TypeScript/React app code outside native build inputs (already excluded from
  // apple.yml paths; launchCheck.ts and index.ts were matched above).
  if (
    filePath.startsWith('apps/mobile/src/') ||
    filePath.startsWith('apps/mobile/app/') ||
    filePath.startsWith('apps/mobile/tv-app/') ||
    filePath.startsWith('apps/mobile/test/')
  ) {
    return { ...NO_JOBS, reason: 'mobile-js-source' };
  }

  // Any other unrecognized path fails open to all four Apple jobs.
  return { ...ALL_JOBS, reason: `unknown-path-fallback:${filePath}` };
}

/**
 * Aggregates job selection across git diff entries.
 *
 * @param {Array<{ status: string, paths: string[] }>} entries
 * @param {{ eventName?: string }} [options]
 */
export function classifyChanges(entries, { eventName = 'pull_request' } = {}) {
  if (eventName !== 'pull_request') {
    return { ...ALL_JOBS, fallback: true, reason: `event:${eventName}` };
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ...ALL_JOBS, fallback: true, reason: 'empty-diff-fallback' };
  }

  const jobs = { ...NO_JOBS };
  const reasons = new Set();
  let fallback = false;

  for (const entry of entries) {
    if (!entry || !Array.isArray(entry.paths) || entry.paths.length === 0) {
      return { ...ALL_JOBS, fallback: true, reason: 'malformed-entry-fallback' };
    }
    for (const p of entry.paths) {
      const result = classifyPath(p);
      jobs.ios ||= result.ios;
      jobs.tvos ||= result.tvos;
      jobs.audio_engine ||= result.audio_engine;
      jobs.watch_kit ||= result.watch_kit;
      reasons.add(result.reason);
      if (result.reason.includes('fallback')) fallback = true;
    }
  }

  return {
    ...jobs,
    fallback,
    reason: [...reasons].sort().join(', '),
  };
}

/**
 * Selects the Xcode build profile for ephemeral unsigned simulator compiles.
 * Only `pull_request` runs targeting `dev` use unoptimized Swift without debug
 * symbols; `dev -> main` promotion PRs, `workflow_dispatch`, PRs targeting
 * other branches, and unexpected/missing event metadata fall back to normal
 * optimized Release.
 *
 * @param {{ eventName?: string, baseRef?: string }} [options]
 */
export function resolveSimulatorCompileProfile({ eventName = '', baseRef = '' } = {}) {
  const event = typeof eventName === 'string' ? eventName.trim() : '';
  const base = typeof baseRef === 'string' ? baseRef.trim() : '';
  if (event === 'pull_request' && base === 'dev') {
    return {
      simulator_fast_compile: true,
      compile_profile: 'dev-pr-fast',
      reason: 'pull_request-targeting-dev',
    };
  }
  const reason =
    event === 'pull_request'
      ? `pull_request-base:${base || 'unknown'}`
      : `event:${event || 'unknown'}`;
  return {
    simulator_fast_compile: false,
    compile_profile: 'release-optimized',
    reason,
  };
}

/**
 * Builds the `simulator` job matrix and guard boolean. Always returns a
 * non-empty `matrix` array because GitHub Actions validates `matrix.include`
 * even when the job's `if:` evaluates to false.
 */
export function buildSimulatorMatrix({ ios, tvos }) {
  const include = [];
  if (ios) include.push(IOS_MATRIX_ENTRY);
  if (tvos) include.push(TVOS_MATRIX_ENTRY);
  return {
    simulator: include.length > 0,
    simulator_matrix: JSON.stringify(include.length > 0 ? include : [IOS_MATRIX_ENTRY]),
  };
}

function runCli() {
  const rawEventName = process.env.GITHUB_EVENT_NAME || '';
  const eventName = rawEventName || 'pull_request';
  const baseRef = process.env.GITHUB_BASE_REF || '';
  let result;

  if (eventName !== 'pull_request') {
    result = classifyChanges([], { eventName });
  } else {
    try {
      const baseRefGit = process.env.APPLE_CHANGES_BASE || 'HEAD^1';
      const headRef = process.env.APPLE_CHANGES_HEAD || 'HEAD';
      // --no-renames emits both old (D) and new (A) paths without fetching blobs on
      // partial (filter: blob:none) checkouts or hitting diff.renameLimit truncation.
      const raw = execFileSync(
        'git',
        ['diff', '--name-status', '--no-renames', '-z', baseRefGit, headRef],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      );
      const entries = parseNameStatusZ(raw);
      result = classifyChanges(entries, { eventName });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`apple-changes: git diff failed (${msg}); failing open to all Apple jobs.`);
      result = { ...ALL_JOBS, fallback: true, reason: 'git-diff-error-fallback' };
    }
  }

  const { simulator, simulator_matrix } = buildSimulatorMatrix(result);
  const compileProfile = resolveSimulatorCompileProfile({ eventName: rawEventName, baseRef });
  const outputs = {
    ios: String(result.ios),
    tvos: String(result.tvos),
    audio_engine: String(result.audio_engine),
    watch_kit: String(result.watch_kit),
    simulator: String(simulator),
    simulator_matrix,
    simulator_fast_compile: String(compileProfile.simulator_fast_compile),
  };

  console.log(
    'Apple CI routing decision:',
    JSON.stringify({
      ...result,
      simulator,
      simulator_fast_compile: compileProfile.simulator_fast_compile,
      compile_profile: compileProfile.compile_profile,
      compile_profile_reason: compileProfile.reason,
    }),
  );

  if (process.env.GITHUB_OUTPUT) {
    const lines = Object.entries(outputs)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
