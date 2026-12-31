import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExpoConfig } from '@expo/config';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plist = require('@expo/plist').default as { parse: (src: string) => Record<string, unknown> };
const { BaseMods, IOSConfig, evalModsAsync, withInfoPlist, withPlugins } = require('expo/config-plugins') as typeof import('expo/config-plugins');
const { withLegacyExpoPlugins } = require('@expo/prebuild-config/build/plugins/withDefaultPlugins') as {
  withLegacyExpoPlugins: (config: ExpoConfig) => ExpoConfig;
};
const appJson = require('./app.json') as { expo: ExpoConfig };
const loadConfig = require('./app.config.js') as (args: { config: ExpoConfig }) => ExpoConfig;

const mobileRoot = fileURLToPath(new URL('.', import.meta.url));
const envKeys = ['SQUIRMY_APP_VARIANT', 'EXPO_PUBLIC_SQUIRMY_BENCH', 'EXPO_TV', 'PLATFORM_NAME', 'SQUIRMY_IOS_WIDGETS', 'SQUIRMY_IOS_WATCH', 'SQUIRMY_IOS_SIRI', 'SQUIRMY_IOS_CARPLAY', 'SQUIRMY_IOS_APP_CLIP_DOMAINS'] as const;
const savedEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));

afterEach(() => {
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function withEnv(values: Partial<Record<(typeof envKeys)[number], string>>) {
  for (const key of envKeys) delete process.env[key];
  Object.assign(process.env, values);
}

/**
 * Evaluates `app.config.js` against Expo's bare iOS template with the same PrivacyInfo,
 * orientation, iPad multitasking, Podfile, and legacy auto-plugin hooks that `expo prebuild` runs.
 */
async function prebuildIos(env: Partial<Record<(typeof envKeys)[number], string>> = {}) {
  withEnv({ SQUIRMY_IOS_WIDGETS: '0', SQUIRMY_IOS_WATCH: '0', ...env });
  const root = mkdtempSync(path.join(tmpdir(), 'squirmy-app-config-'));
  const projectRoot = path.join(root, 'mobile');
  mkdirSync(projectRoot);
  const template = path.join(path.dirname(require.resolve('expo/package.json')), 'template.tgz');
  require('tar').x({ cwd: projectRoot, file: template, strip: 1, sync: true }, ['package/ios']);
  symlinkSync(path.join(mobileRoot, 'modules'), path.join(projectRoot, 'modules'), 'dir');
  symlinkSync(path.join(mobileRoot, 'assets'), path.join(projectRoot, 'assets'), 'dir');
  symlinkSync(path.join(mobileRoot, '..', 'watch'), path.join(root, 'watch'), 'dir');

  // Keep the template's Xcode target name (`HelloWorld`) aligned with the evaluated config name.
  const raw = structuredClone(appJson.expo);
  const resolved = loadConfig({ config: raw });
  const configForTemplate: ExpoConfig = { ...resolved, name: 'HelloWorld' };
  const plugins = (configForTemplate.plugins ?? []).filter(plugin => {
    const id = Array.isArray(plugin) ? plugin[0] : plugin;
    return id !== 'expo-router' && id !== 'expo-sqlite' && id !== 'expo-secure-store' && id !== 'expo-font'
      && id !== '@react-native-tvos/config-tv';
  });
  let modConfig: ExpoConfig = { ...configForTemplate, plugins: [], _internal: { projectRoot: mobileRoot } };
  modConfig = IOSConfig.Orientation.withOrientation(modConfig);
  modConfig = IOSConfig.RequiresFullScreen.withRequiresFullScreen(modConfig);
  modConfig = IOSConfig.Scheme.withScheme(modConfig);
  modConfig = withInfoPlist(modConfig, mod => ({ ...mod, modResults: { ...mod.modResults, ...resolved.ios?.infoPlist } }));
  modConfig = IOSConfig.PrivacyInfo.withPrivacyInfo(modConfig);
  modConfig = withPlugins(modConfig, plugins as Parameters<typeof withPlugins>[1]);
  modConfig = withLegacyExpoPlugins(modConfig);
  // Seed projectRoot so static plugins resolve from apps/mobile.
  writeFileSync(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'test', dependencies: { 'expo-dev-client': '*' } }));
  await evalModsAsync(BaseMods.withIosBaseMods(modConfig), { projectRoot, platforms: ['ios'] });

  const infoPlist = plist.parse(readFileSync(path.join(projectRoot, 'ios/HelloWorld/Info.plist'), 'utf8'));
  const privacyPath = path.join(projectRoot, 'ios/HelloWorld/PrivacyInfo.xcprivacy');
  const privacy = existsSync(privacyPath) ? plist.parse(readFileSync(privacyPath, 'utf8')) : null;
  const podfile = readFileSync(path.join(projectRoot, 'ios/Podfile'), 'utf8');
  const pbxproj = readFileSync(path.join(projectRoot, 'ios/HelloWorld.xcodeproj/project.pbxproj'), 'utf8');
  return {
    resolved,
    infoPlist,
    privacy,
    podfile,
    pbxproj,
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe('iOS App Store prebuild configuration', () => {
  it('declares Required Reason APIs, iPad multitasking orientations, and strips dev/bench modules in Release builds', async () => {
    const result = await prebuildIos();
    try {
      expect(result.privacy).not.toBeNull();
      expect(result.privacy?.NSPrivacyTracking).toBe(false);
      expect(result.privacy?.NSPrivacyCollectedDataTypes).toEqual([]);
      const apiTypes = new Map(
        ((result.privacy?.NSPrivacyAccessedAPITypes as Array<{ NSPrivacyAccessedAPIType: string; NSPrivacyAccessedAPITypeReasons: string[] }>) ?? [])
          .map(entry => [entry.NSPrivacyAccessedAPIType, entry.NSPrivacyAccessedAPITypeReasons]),
      );
      expect(apiTypes.get('NSPrivacyAccessedAPICategoryUserDefaults')).toContain('CA92.1');
      expect(apiTypes.get('NSPrivacyAccessedAPICategorySystemBootTime')).toContain('35F9.1');
      expect(apiTypes.get('NSPrivacyAccessedAPICategoryFileTimestamp')).toContain('C617.1');
      expect(apiTypes.get('NSPrivacyAccessedAPICategoryDiskSpace')).toContain('E174.1');
      expect(result.pbxproj).toContain('PrivacyInfo.xcprivacy in Resources');

      // ITMS-90474: iPad multitasking requires all four orientations when supportsTablet is true.
      expect(result.infoPlist['UISupportedInterfaceOrientations~ipad']).toEqual(expect.arrayContaining([
        'UIInterfaceOrientationPortrait',
        'UIInterfaceOrientationPortraitUpsideDown',
        'UIInterfaceOrientationLandscapeLeft',
        'UIInterfaceOrientationLandscapeRight',
      ]));

      // Release builds must not pick up expo-dev-client's Bonjour entry, generated exp+ scheme, or strip phase.
      expect(result.infoPlist.NSBonjourServices).toBeUndefined();
      const schemes = ((result.infoPlist.CFBundleURLTypes as Array<{ CFBundleURLSchemes?: string[] }>) ?? [])
        .flatMap(entry => entry.CFBundleURLSchemes ?? []);
      expect(schemes).toContain('squirmy');
      expect(schemes.some(scheme => scheme.startsWith('exp+'))).toBe(false);
      expect(result.pbxproj).not.toContain('Strip Local Network Keys for Release');

      expect(result.podfile).toContain(
        "use_expo_modules!(exclude: ['bench', 'expo-dev-client', 'expo-dev-launcher', 'expo-dev-menu', 'expo-dev-menu-interface', 'expo-manifests', 'expo-updates-interface'])",
      );
    } finally {
      result.clean();
    }
  });

  it('keeps SquirmyBench linked in bench builds while excluding expo-dev-client', async () => {
    const result = await prebuildIos({ SQUIRMY_APP_VARIANT: 'bench' });
    try {
      expect(result.podfile).toContain(
        "use_expo_modules!(exclude: ['expo-dev-client', 'expo-dev-launcher', 'expo-dev-menu', 'expo-dev-menu-interface', 'expo-manifests', 'expo-updates-interface'])",
      );
      expect(result.podfile).not.toContain("'bench'");
      expect(result.infoPlist.NSBonjourServices).toBeUndefined();
    } finally {
      result.clean();
    }
  });

  it('keeps expo-dev-client in development builds while excluding SquirmyBench', async () => {
    const result = await prebuildIos({ SQUIRMY_APP_VARIANT: 'development' });
    try {
      expect(result.podfile).toContain("use_expo_modules!(exclude: ['bench'])");
      expect(result.infoPlist.NSBonjourServices).toEqual(['_expo._tcp']);
      const schemes = ((result.infoPlist.CFBundleURLTypes as Array<{ CFBundleURLSchemes?: string[] }>) ?? [])
        .flatMap(entry => entry.CFBundleURLSchemes ?? []);
      expect(schemes).toContain('squirmy-dev');
      expect(schemes.some(scheme => scheme.startsWith('exp+'))).toBe(false);
    } finally {
      result.clean();
    }
  });

  it('preserves privacyManifests and Release pod exclusions on tvOS builds', async () => {
    const result = await prebuildIos({ EXPO_TV: '1' });
    try {
      expect(result.privacy?.NSPrivacyTracking).toBe(false);
      expect(result.podfile).toContain(
        "use_expo_modules!(exclude: ['bench', 'expo-dev-client', 'expo-dev-launcher', 'expo-dev-menu', 'expo-dev-menu-interface', 'expo-manifests', 'expo-updates-interface'])",
      );
      expect(result.infoPlist.NSBonjourServices).toEqual(['_squirmy._tcp']);
    } finally {
      result.clean();
    }
  });
});
