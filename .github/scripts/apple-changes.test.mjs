import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSimulatorMatrix,
  classifyChanges,
  classifyPath,
  parseNameStatusZ,
  resolveSimulatorCompileProfile,
} from './apple-changes.mjs';

const ROUTER_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'apple-changes.mjs');

test('Android-only native module sources and assets skip all Apple jobs', () => {
  const androidOnly = [
    'apps/mobile/modules/audio-engine/android/src/main/java/com/squirmy/audio/AudioEngineModule.kt',
    'apps/mobile/modules/folders/android/src/main/java/com/squirmy/folders/FoldersModule.kt',
    'apps/mobile/modules/now-playing/android/src/main/java/com/squirmy/nowplaying/WavyBarModule.kt',
    'apps/mobile/assets/adaptive-icon.png',
    'apps/mobile/assets/adaptive-icon-monochrome.png',
  ];

  for (const file of androidOnly) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: false, tvos: false, audio_engine: false, watch_kit: false },
      `expected 0 Apple jobs for ${file}`,
    );
  }

  const agg = classifyChanges(androidOnly.map((p) => ({ status: 'M', paths: [p] })));
  assert.equal(agg.ios, false);
  assert.equal(agg.tvos, false);
  assert.equal(agg.audio_engine, false);
  assert.equal(agg.watch_kit, false);

  const matrix = buildSimulatorMatrix(agg);
  assert.equal(matrix.simulator, false);
  // Matrix must remain non-empty JSON for GitHub Actions expression validation.
  assert.ok(JSON.parse(matrix.simulator_matrix).length >= 1);
});

test('non-native bridge, watch UITests, markdown docs, and module JS tests skip Apple jobs', () => {
  const ignored = [
    'apps/clip/bridge/bridge.js',
    'apps/clip/bridge/index.html',
    'apps/watch/UITests/SmokeUITests.swift',
    'apps/watch/README.md',
    'apps/mobile/modules/audio-engine/visualizer.test.ts',
    'apps/mobile/modules/watch/app.plugin.test.ts',
    'apps/mobile/modules/app-clip/bridge.test.ts',
  ];
  for (const file of ignored) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: false, tvos: false, audio_engine: false, watch_kit: false },
      `expected 0 Apple jobs for ${file}`,
    );
  }
});

test('iOS-only modules and targets skip tvOS and audio-engine while keeping iOS', () => {
  for (const file of [
    'apps/mobile/modules/carplay/ios/CarPlayModule.swift',
    'apps/mobile/modules/app-intents/ios/AppIntentsModule.swift',
    'apps/mobile/modules/app-clip/app.plugin.js',
    'apps/mobile/modules/scroll-edges/ios/ScrollEdgesAppDelegate.swift',
    'apps/mobile/modules/watch/ios/WatchModule.swift',
    'apps/watch/App/ContentView.swift',
    'apps/watch/Widgets/NowPlayingWidget.swift',
    '.github/scripts/check-clip-privacy.sh',
    '.github/scripts/strip-app-clip-target.sh',
  ]) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: true, tvos: false, audio_engine: false, watch_kit: false },
      `unexpected jobs for ${file}`,
    );
  }

  for (const file of [
    'apps/watch/SquirmyKit/Sources/SquirmyKit/Models/Catalog.swift',
    'apps/clip/Views/RemoteView.swift',
    'apps/clip/Remote/JamClient.swift',
    'apps/clip/Tests/JamHTTPTests.swift',
  ]) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: true, tvos: false, audio_engine: false, watch_kit: true },
      `unexpected jobs for ${file}`,
    );
  }
});

test('tvOS-only modules and assets run only tvOS launch check', () => {
  for (const file of [
    'apps/mobile/modules/tv-artwork/ios/TVArtworkModule.swift',
    'apps/mobile/modules/tv-discovery/ios/TVDiscoveryModule.swift',
    'apps/mobile/modules/tv-menu/ios/TVMenuModule.swift',
    'apps/mobile/modules/tv-search/ios/TVSearchModule.swift',
    'apps/mobile/assets/tv/brand-assets.cjs',
  ]) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: false, tvos: true, audio_engine: false, watch_kit: false },
      `unexpected jobs for ${file}`,
    );
  }

  const matrix = buildSimulatorMatrix({ ios: false, tvos: true });
  assert.equal(matrix.simulator, true);
  assert.deepEqual(JSON.parse(matrix.simulator_matrix), [
    { name: 'tvOS', platform: 'tvOS', sdk: 'appletvsimulator', tv: '1' },
  ]);
});

test('audio-engine core triggers iOS, tvOS, and Audio engine tests', () => {
  const res = classifyPath('apps/mobile/modules/audio-engine/core/Sources/SquirmyAudioCore/Engine.swift');
  assert.deepEqual(
    { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
    { ios: true, tvos: true, audio_engine: true, watch_kit: false },
  );

  const wrapper = classifyPath('apps/mobile/modules/audio-engine/ios/AudioEngineModule.swift');
  assert.deepEqual(
    { ios: wrapper.ios, tvos: wrapper.tvos, audio_engine: wrapper.audio_engine, watch_kit: wrapper.watch_kit },
    { ios: true, tvos: true, audio_engine: false, watch_kit: false },
  );
});

test('shared Apple modules, config, lockfiles, and patches run both iOS and tvOS', () => {
  for (const file of [
    'apps/mobile/modules/lists/ios/ListView.swift',
    'apps/mobile/modules/now-playing/ios/SliderBarView.swift',
    'apps/mobile/modules/apple-target.js',
    'apps/mobile/app.config.js',
    'apps/mobile/app.json',
    'apps/mobile/package.json',
    'package.json',
    'package-lock.json',
    'patches/react-native+0.88.1-0.patch',
    '.github/scripts/launch-check.sh',
  ]) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: true, tvos: true, audio_engine: false, watch_kit: false },
      `unexpected jobs for ${file}`,
    );
  }
});

test('renames and copies evaluate BOTH old and new paths', () => {
  // Rename from Android-only -> iOS audio wrapper: must trigger iOS + tvOS.
  const raw1 =
    'R100\0apps/mobile/modules/audio-engine/android/Foo.kt\0apps/mobile/modules/audio-engine/ios/Foo.swift\0';
  const entries1 = parseNameStatusZ(raw1);
  assert.deepEqual(entries1, [
    {
      status: 'R100',
      paths: [
        'apps/mobile/modules/audio-engine/android/Foo.kt',
        'apps/mobile/modules/audio-engine/ios/Foo.swift',
      ],
    },
  ]);
  const res1 = classifyChanges(entries1);
  assert.equal(res1.ios, true);
  assert.equal(res1.tvos, true);
  assert.equal(res1.audio_engine, false);
  assert.equal(res1.watch_kit, false);

  // Rename from iOS-only CarPlay -> tvOS-only tv-menu: must trigger BOTH iOS and tvOS.
  const raw2 =
    'R082\0apps/mobile/modules/carplay/ios/A.swift\0apps/mobile/modules/tv-menu/ios/A.swift\0';
  const res2 = classifyChanges(parseNameStatusZ(raw2));
  assert.equal(res2.ios, true);
  assert.equal(res2.tvos, true);

  // Rename out of SquirmyKit into Watch App: old path still triggers watch_kit + ios.
  const raw3 =
    'R095\0apps/watch/SquirmyKit/Sources/SquirmyKit/Old.swift\0apps/watch/App/Old.swift\0';
  const res3 = classifyChanges(parseNameStatusZ(raw3));
  assert.equal(res3.ios, true);
  assert.equal(res3.watch_kit, true);
  assert.equal(res3.tvos, false);

  // Copy from known non-Apple file into unknown top-level path: fails open to all 4 jobs.
  const raw4 = 'C100\0apps/server/src/a.ts\0native/new-lib/foo.c\0';
  const res4 = classifyChanges(parseNameStatusZ(raw4));
  assert.equal(res4.ios, true);
  assert.equal(res4.tvos, true);
  assert.equal(res4.audio_engine, true);
  assert.equal(res4.watch_kit, true);
  assert.equal(res4.fallback, true);
});

test('unknown or ambiguous inputs fail open positively to all 4 Apple jobs', () => {
  const unknownInputs = [
    'native/libfoo/foo.c',
    'apps/mobile/Podfile',
    'apps/mobile/modules/brand-new-module/ios/New.swift',
    'apps/mobile/modules/new-helper.js',
    'unrecognized-root-config.toml',
    '.github/workflows/apple.yml',
    '.github/scripts/apple-changes.mjs',
  ];

  for (const file of unknownInputs) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: true, tvos: true, audio_engine: true, watch_kit: true },
      `expected fail-open for ${file}`,
    );
  }

  // Empty diff on pull_request fails open.
  const emptyPr = classifyChanges([], { eventName: 'pull_request' });
  assert.deepEqual(
    { ios: emptyPr.ios, tvos: emptyPr.tvos, audio_engine: emptyPr.audio_engine, watch_kit: emptyPr.watch_kit },
    { ios: true, tvos: true, audio_engine: true, watch_kit: true },
  );
  assert.equal(emptyPr.fallback, true);

  // workflow_dispatch always runs all 4 jobs.
  const dispatch = classifyChanges([], { eventName: 'workflow_dispatch' });
  assert.deepEqual(
    { ios: dispatch.ios, tvos: dispatch.tvos, audio_engine: dispatch.audio_engine, watch_kit: dispatch.watch_kit },
    { ios: true, tvos: true, audio_engine: true, watch_kit: true },
  );
});

test('mixed PR with unrelated server/web/docs files preserves narrow Apple routing', () => {
  const raw = [
    'M\0apps/server/src/index.ts',
    'M\0docs/use/ios.md',
    'M\0apps/clip/Views/RemoteView.swift',
    'M\0apps/mobile/src/screens/Home.tsx',
  ].join('\0') + '\0';

  const res = classifyChanges(parseNameStatusZ(raw));
  assert.deepEqual(
    { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
    { ios: true, tvos: false, audio_engine: false, watch_kit: true },
  );
  assert.equal(res.fallback, false);
});

test('parseNameStatusZ handles spaces in file paths and rejects malformed records', () => {
  const raw = 'M\0apps/watch/App/My View.swift\0';
  assert.deepEqual(parseNameStatusZ(raw), [
    { status: 'M', paths: ['apps/watch/App/My View.swift'] },
  ]);
  assert.throws(() => parseNameStatusZ('R100\0only-one-path\0'));
});

test('non-Apple packaging, site, and mobile vitest test helpers do not trigger fallback', () => {
  for (const file of [
    'packaging/macos/build-dmg.sh',
    'site/index.html',
    'apps/mobile/test/playback.tsx',
    'Dockerfile.site',
    'Dockerfile.site.dockerignore',
    'release.config.mjs',
    'apps/mobile/vitest.config.mjs',
    'apps/mobile/tsconfig.json',
  ]) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: false, tvos: false, audio_engine: false, watch_kit: false },
      `expected 0 Apple jobs for ${file}`,
    );
  }
});

test('JS/TS wrappers inside single-platform modules stay shared across iOS and tvOS', () => {
  for (const file of [
    'apps/mobile/modules/app-intents/index.ts',
    'apps/mobile/modules/watch/index.ts',
    'apps/mobile/modules/carplay/index.ts',
    'apps/mobile/modules/tv-menu/index.ts',
  ]) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: true, tvos: true, audio_engine: false, watch_kit: false },
      `expected both iOS and tvOS for shared JS wrapper ${file}`,
    );
  }

  // Unrecognized non-native/non-JS file inside a known module fails open.
  const odd = classifyPath('apps/mobile/modules/app-intents/extra/data.bin');
  assert.deepEqual(
    { ios: odd.ios, tvos: odd.tvos, audio_engine: odd.audio_engine, watch_kit: odd.watch_kit },
    { ios: true, tvos: true, audio_engine: true, watch_kit: true },
  );
});

test('expo-module.config.json and *.podspec inside single-platform modules validate both iOS and tvOS', () => {
  for (const file of [
    'apps/mobile/modules/carplay/expo-module.config.json',
    'apps/mobile/modules/carplay/ios/SquirmyCarPlay.podspec',
    'apps/mobile/modules/app-intents/SquirmyAppIntents.podspec',
    'apps/mobile/modules/app-intents/expo-module.config.json',
    'apps/mobile/modules/watch/ios/SquirmyWatchBridge.podspec',
    'apps/mobile/modules/scroll-edges/ios/SquirmyScrollEdges.podspec',
    'apps/mobile/modules/tv-menu/expo-module.config.json',
    'apps/mobile/modules/tv-menu/ios/SquirmyTVMenu.podspec',
    'apps/mobile/modules/tv-artwork/ios/SquirmyTVArtwork.podspec',
  ]) {
    const res = classifyPath(file);
    assert.deepEqual(
      { ios: res.ios, tvos: res.tvos, audio_engine: res.audio_engine, watch_kit: res.watch_kit },
      { ios: true, tvos: true, audio_engine: false, watch_kit: false },
      `expected both iOS and tvOS for autolinking manifest ${file}`,
    );
  }
});

function runRouterCli(cwd, outputFile, overrides = {}) {
  const env = { ...process.env };
  delete env.GITHUB_EVENT_NAME;
  delete env.GITHUB_BASE_REF;
  delete env.APPLE_CHANGES_BASE;
  delete env.APPLE_CHANGES_HEAD;
  env.GITHUB_OUTPUT = outputFile;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  execFileSync('node', [ROUTER_SCRIPT], { cwd, env, stdio: 'pipe' });
  return Object.fromEntries(
    readFileSync(outputFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => {
        const idx = line.indexOf('=');
        return [line.slice(0, idx), line.slice(idx + 1)];
      }),
  );
}

test('CLI handles modified rename on a blob:none depth-2 sparse clone without fetching blobs', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'apple-changes-partial-'));
  try {
    const originDir = path.join(work, 'origin.git');
    const seedDir = path.join(work, 'seed');
    const cloneDir = path.join(work, 'clone');

    execFileSync('git', ['init', '--bare', originDir], { stdio: 'ignore' });
    execFileSync('git', ['-C', originDir, 'config', 'uploadpack.allowFilter', 'true']);

    execFileSync('git', ['clone', originDir, seedDir], { stdio: 'ignore' });
    execFileSync('git', ['-C', seedDir, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', seedDir, 'config', 'user.name', 'Test']);

    const androidFile = path.join(seedDir, 'apps/mobile/modules/audio-engine/android/Big.kt');
    mkdirSync(path.dirname(androidFile), { recursive: true });
    writeFileSync(androidFile, 'class Big {\n' + '  // line\n'.repeat(200) + '}\n');
    execFileSync('git', ['-C', seedDir, 'add', '.']);
    execFileSync('git', ['-C', seedDir, 'commit', '-m', 'base'], { stdio: 'ignore' });

    // Modified rename across platform boundaries (android -> ios).
    rmSync(androidFile);
    const iosFile = path.join(seedDir, 'apps/mobile/modules/audio-engine/ios/Big.swift');
    mkdirSync(path.dirname(iosFile), { recursive: true });
    writeFileSync(iosFile, 'final class Big {\n' + '  // line\n'.repeat(190) + '  let x = 1\n}\n');
    execFileSync('git', ['-C', seedDir, 'add', '-A']);
    execFileSync('git', ['-C', seedDir, 'commit', '-m', 'rename with edit'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seedDir, 'push', 'origin', 'HEAD'], { stdio: 'ignore' });

    // Clone with filter=blob:none + depth=2 + sparse-checkout, then break the promisor
    // remote so any attempt to fetch missing blobs immediately fails.
    execFileSync(
      'git',
      ['clone', '--filter=blob:none', '--depth=2', '--no-checkout', `file://${originDir}`, cloneDir],
      { stdio: 'ignore' },
    );
    execFileSync('git', ['-C', cloneDir, 'remote', 'set-url', 'origin', `file://${path.join(work, 'missing.git')}`]);

    // Missing GITHUB_BASE_REF -> falls back to normal optimized Release.
    const out = runRouterCli(cloneDir, path.join(work, 'github_output_missing_base.txt'), {
      GITHUB_EVENT_NAME: 'pull_request',
    });
    assert.equal(out.ios, 'true');
    assert.equal(out.tvos, 'true');
    assert.equal(out.audio_engine, 'false');
    assert.equal(out.watch_kit, 'false');
    assert.equal(out.simulator, 'true');
    assert.equal(out.simulator_fast_compile, 'false');

    // pull_request targeting dev -> fast compile enabled.
    const devOut = runRouterCli(cloneDir, path.join(work, 'github_output_dev.txt'), {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_BASE_REF: 'dev',
    });
    assert.equal(devOut.ios, 'true');
    assert.equal(devOut.tvos, 'true');
    assert.equal(devOut.simulator_fast_compile, 'true');

    // dev -> main promotion PR -> normal optimized Release retained.
    const mainOut = runRouterCli(cloneDir, path.join(work, 'github_output_main.txt'), {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_BASE_REF: 'main',
    });
    assert.equal(mainOut.simulator_fast_compile, 'false');

    // workflow_dispatch -> all Apple jobs and normal optimized Release retained.
    const dispatchOut = runRouterCli(cloneDir, path.join(work, 'github_output_dispatch.txt'), {
      GITHUB_EVENT_NAME: 'workflow_dispatch',
    });
    assert.equal(dispatchOut.ios, 'true');
    assert.equal(dispatchOut.tvos, 'true');
    assert.equal(dispatchOut.audio_engine, 'true');
    assert.equal(dispatchOut.watch_kit, 'true');
    assert.equal(dispatchOut.simulator, 'true');
    assert.equal(dispatchOut.simulator_fast_compile, 'false');

    // Missing GITHUB_EVENT_NAME even with GITHUB_BASE_REF=dev -> normal optimized Release retained.
    const missingEventOut = runRouterCli(cloneDir, path.join(work, 'github_output_missing_event.txt'), {
      GITHUB_BASE_REF: 'dev',
    });
    assert.equal(missingEventOut.simulator_fast_compile, 'false');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('resolveSimulatorCompileProfile enables fast compile only for pull_request targeting dev', () => {
  assert.deepEqual(
    resolveSimulatorCompileProfile({ eventName: 'pull_request', baseRef: 'dev' }),
    {
      simulator_fast_compile: true,
      compile_profile: 'dev-pr-fast',
      reason: 'pull_request-targeting-dev',
    },
  );

  const fallbackCases = [
    { eventName: 'pull_request', baseRef: 'main' },
    { eventName: 'pull_request', baseRef: 'feat-stacked' },
    { eventName: 'pull_request', baseRef: '' },
    { eventName: 'workflow_dispatch', baseRef: '' },
    { eventName: 'workflow_dispatch', baseRef: 'dev' },
    { eventName: 'push', baseRef: 'dev' },
    { eventName: 'merge_group', baseRef: 'dev' },
    { eventName: '', baseRef: 'dev' },
    {},
  ];

  for (const input of fallbackCases) {
    const res = resolveSimulatorCompileProfile(input);
    assert.equal(
      res.simulator_fast_compile,
      false,
      `expected optimized Release fallback for ${JSON.stringify(input)}`,
    );
    assert.equal(res.compile_profile, 'release-optimized');
  }
});
