import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plist = require('@expo/plist').default as {
  build: (obj: Record<string, unknown>) => string;
  parse: (xml: string) => Record<string, unknown>;
};
const { BaseMods, evalModsAsync } = require('expo/config-plugins') as {
  BaseMods: {
    withIosBaseMods: (config: Record<string, unknown>) => Record<string, unknown>;
  };
  evalModsAsync: (
    config: Record<string, unknown>,
    props: { projectRoot: string; platforms: string[] },
  ) => Promise<Record<string, unknown>>;
};
const xcode = require('xcode') as {
  project: (filepath: string) => XcodeProject;
};

interface XcodeProject {
  parseSync: () => XcodeProject;
  writeSync: () => string;
  hash: {
    project: {
      rootObject: string;
      objects: Record<string, Record<string, unknown>>;
    };
  };
}

const appClipPlugin = require('./app.plugin.js') as ((
  config: Record<string, unknown>,
  options?: { domains?: string },
) => Record<string, unknown>) & {
  clipDomains: (value?: string) => string[];
  clipEntitlements: (bundle: string, domains: string[]) => Record<string, unknown>;
  clipDisplayName: (config?: Record<string, unknown>) => string;
  clipInfoPlist: (config: Record<string, unknown>, domains: string[]) => Record<string, unknown>;
  appDomains: (existing: string[], domains: string[], configured?: string[]) => string[];
  compilationConditions: (existing?: string | string[]) => string;
  guestSources: (root: string) => string[];
};
const {
  clipDomains,
  clipEntitlements,
  clipDisplayName,
  clipInfoPlist,
  appDomains,
  compilationConditions,
  guestSources,
} = appClipPlugin;

const { findGroup, findTarget, quote, settingsByConfiguration, unquote } = require('../apple-target.js') as {
  findGroup: (project: XcodeProject, folder: string) => { uuid: string; group: { children: { value: string }[] } } | null;
  findTarget: (project: XcodeProject, name: string) => {
    uuid: string;
    target: {
      buildConfigurationList: string;
      buildPhases: { value: string }[];
      dependencies?: { value: string }[];
      productReference: string;
    };
  } | null;
  quote: (value: unknown) => string;
  settingsByConfiguration: (project: XcodeProject, listId: string) => Record<string, Record<string, unknown>>;
  unquote: (value: unknown) => string;
};

const minimalPbxproj = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 54;
	objects = {

/* Begin PBXBuildFile section */
		13B07FBC1A68108700A75B9A /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 13B07FB01A68108700A75B9A /* AppDelegate.swift */; };
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
		13B07F961A680F5B00A75B9A /* Squirmy.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = Squirmy.app; sourceTree = BUILT_PRODUCTS_DIR; };
		13B07FB01A68108700A75B9A /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		13B07F8C1A680F5B00A75B9A /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		13B07FAE1A68108700A75B9A /* Squirmy */ = {
			isa = PBXGroup;
			children = (
				13B07FB01A68108700A75B9A /* AppDelegate.swift */,
			);
			name = Squirmy;
			path = Squirmy;
			sourceTree = "<group>";
		};
		832341AE1AAA6A7D00B99B32 /* Products */ = {
			isa = PBXGroup;
			children = (
				13B07F961A680F5B00A75B9A /* Squirmy.app */,
			);
			name = Products;
			sourceTree = "<group>";
		};
		83CBB9F61A601CBA00E9B192 = {
			isa = PBXGroup;
			children = (
				13B07FAE1A68108700A75B9A /* Squirmy */,
				832341AE1AAA6A7D00B99B32 /* Products */,
			);
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		13B07F861A680F5B00A75B9A /* Squirmy */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "Squirmy" */;
			buildPhases = (
				13B07F871A680F5B00A75B9A /* Sources */,
				13B07F8C1A680F5B00A75B9A /* Frameworks */,
				13B07F8E1A680F5B00A75B9A /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = Squirmy;
			productName = Squirmy;
			productReference = 13B07F961A680F5B00A75B9A /* Squirmy.app */;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		83CBB9F71A601CBA00E9B192 /* Project object */ = {
			isa = PBXProject;
			attributes = {
			};
			buildConfigurationList = 83CBB9FA1A601CBA00E9B192 /* Build configuration list for PBXProject "Squirmy" */;
			compatibilityVersion = "Xcode 12.0";
			developmentRegion = en;
			hasScannedForEncodings = 0;
			knownRegions = (
				en,
			);
			mainGroup = 83CBB9F61A601CBA00E9B192;
			productRefGroup = 832341AE1AAA6A7D00B99B32 /* Products */;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				13B07F861A680F5B00A75B9A /* Squirmy */,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		13B07F8E1A680F5B00A75B9A /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		13B07F871A680F5B00A75B9A /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				13B07FBC1A68108700A75B9A /* AppDelegate.swift in Sources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
		13B07F941A680F5B00A75B9A /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_ENTITLEMENTS = Squirmy/Squirmy.entitlements;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = "TEAM111111";
				INFOPLIST_FILE = Squirmy/Info.plist;
				IPHONEOS_DEPLOYMENT_TARGET = "26.0";
				MARKETING_VERSION = 1.0.0;
				PRODUCT_BUNDLE_IDENTIFIER = com.isaacthoman.squirmy;
				PRODUCT_NAME = Squirmy;
				SWIFT_ACTIVE_COMPILATION_CONDITIONS = "$(inherited) DEBUG";
				SWIFT_VERSION = "5.0";
			};
			name = Debug;
		};
		13B07F951A680F5B00A75B9A /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_ENTITLEMENTS = Squirmy/Squirmy.entitlements;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = "TEAM111111";
				INFOPLIST_FILE = Squirmy/Info.plist;
				IPHONEOS_DEPLOYMENT_TARGET = "26.0";
				MARKETING_VERSION = 1.0.0;
				PRODUCT_BUNDLE_IDENTIFIER = com.isaacthoman.squirmy;
				PRODUCT_NAME = Squirmy;
				SWIFT_VERSION = "5.0";
			};
			name = Release;
		};
		83CBBA201A601CBA00E9B192 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				IPHONEOS_DEPLOYMENT_TARGET = "26.0";
			};
			name = Debug;
		};
		83CBBA211A601CBA00E9B192 /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				IPHONEOS_DEPLOYMENT_TARGET = "26.0";
			};
			name = Release;
		};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "Squirmy" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				13B07F941A680F5B00A75B9A /* Debug */,
				13B07F951A680F5B00A75B9A /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
		83CBB9FA1A601CBA00E9B192 /* Build configuration list for PBXProject "Squirmy" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				83CBBA201A601CBA00E9B192 /* Debug */,
				83CBBA211A601CBA00E9B192 /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
/* End XCConfigurationList section */
	};
	rootObject = 83CBB9F71A601CBA00E9B192 /* Project object */;
}
`;

function createFixtureWorkspace() {
  const realMobileRoot = path.resolve(import.meta.dirname, '../..');
  const root = mkdtempSync(path.join(tmpdir(), 'squirmy-clip-plugin-'));
  const projectRoot = path.join(root, 'mobile');
  const iosRoot = path.join(projectRoot, 'ios');
  const appDir = path.join(iosRoot, 'Squirmy');
  const xcodeprojDir = path.join(iosRoot, 'Squirmy.xcodeproj');

  mkdirSync(appDir, { recursive: true });
  mkdirSync(xcodeprojDir, { recursive: true });
  mkdirSync(path.join(root, 'clip', 'Remote'), { recursive: true });
  mkdirSync(path.join(root, 'clip', 'Views'), { recursive: true });
  mkdirSync(path.join(root, 'watch', 'SquirmyKit', 'Sources', 'SquirmyKit', 'Models'), { recursive: true });
  mkdirSync(path.join(root, 'watch', 'SquirmyKit', 'Sources', 'SquirmyKit', 'Color'), { recursive: true });
  mkdirSync(path.join(root, 'watch', 'SquirmyKit', 'Sources', 'SquirmyKit', 'Session'), { recursive: true });
  mkdirSync(path.join(root, 'watch', 'SquirmyKit', 'Sources', 'SquirmyKit', 'Support'), { recursive: true });

  symlinkSync(path.join(realMobileRoot, 'modules'), path.join(projectRoot, 'modules'));
  symlinkSync(path.join(realMobileRoot, 'assets'), path.join(projectRoot, 'assets'));

  writeFileSync(path.join(root, 'clip', 'ClipApp.swift'), 'struct SquirmyClipApp {}\n');
  writeFileSync(path.join(root, 'clip', 'PrivacyInfo.xcprivacy'), '<plist version="1.0"><dict/></plist>\n');
  writeFileSync(path.join(root, 'clip', 'Remote', 'JamAPI.swift'), 'struct JamAPI {}\n');
  writeFileSync(path.join(root, 'clip', 'Views', 'RemoteView.swift'), 'struct RemoteView {}\n');
  writeFileSync(path.join(root, 'clip', 'Views', 'OldView.swift'), 'struct OldView {}\n');

  for (const rel of [
    'Models/Session.swift',
    'Color/ArtTone.swift',
    'Color/Backdrop.swift',
    'Color/CoverPalette.swift',
    'Color/ThumbHash.swift',
    'Session/Reducer.swift',
    'Session/Sleep.swift',
    'Support/Format.swift',
  ]) {
    writeFileSync(path.join(root, 'watch', 'SquirmyKit', 'Sources', 'SquirmyKit', rel), '// fixture\n');
  }

  writeFileSync(path.join(appDir, 'AppDelegate.swift'), 'class AppDelegate {}\n');
  writeFileSync(path.join(appDir, 'Info.plist'), plist.build({ CFBundleName: 'Squirmy' }));
  writeFileSync(
    path.join(appDir, 'Squirmy.entitlements'),
    plist.build({
      'com.apple.developer.associated-domains': [
        'webcredentials:auth.example.com',
        'applinks:keep.example.net',
      ],
    }),
  );
  const pbxprojPath = path.join(xcodeprojDir, 'project.pbxproj');
  writeFileSync(pbxprojPath, minimalPbxproj);

  return { root, projectRoot, iosRoot, appDir, pbxprojPath };
}

async function runPlugin(
  projectRoot: string,
  config: Record<string, unknown>,
  options: { domains?: string },
) {
  let next = appClipPlugin(config, options);
  next = BaseMods.withIosBaseMods(next);
  return evalModsAsync(next, { projectRoot, platforms: ['ios'] });
}

function phaseBasenames(project: XcodeProject, targetName: string, phaseIsa: string): string[] {
  const found = findTarget(project, targetName);
  if (!found) return [];
  const objects = project.hash.project.objects;
  const phase = found.target.buildPhases
    .map(({ value }) => objects[phaseIsa]?.[value] as { files?: { value: string }[] } | undefined)
    .find(Boolean);
  return (phase?.files ?? []).map(({ value }) => {
    const buildFile = objects.PBXBuildFile?.[value] as { fileRef?: string } | undefined;
    const ref = buildFile?.fileRef ? objects.PBXFileReference?.[buildFile.fileRef] as { path?: unknown } | undefined : undefined;
    return path.basename(unquote(ref?.path));
  });
}

describe('Listen Together App Clip provisioning', () => {
  it('opts in only for configured public hosts and collapses equivalent spellings', () => {
    expect(clipDomains()).toEqual([]);
    expect(clipDomains('  ')).toEqual([]);
    expect(clipDomains('Music.Example.com, music.example.com, other.example.org')).toEqual([
      'music.example.com',
      'other.example.org',
    ]);
    expect(clipDomains('music.xn--p1ai, xn--bcher-kva.example.com, jam.xn--vermgensberater-ctb')).toEqual([
      'music.xn--p1ai',
      'xn--bcher-kva.example.com',
      'jam.xn--vermgensberater-ctb',
    ]);
  });

  it.each([
    'https://music.example.com',
    'music.example.com:443',
    'music.example.com/jam',
    '*.example.com',
    'localhost',
    '127.0.0.1',
    '::1',
    '127.0.0.0x1',
    '0x7f.0.0.1',
    'music.local',
    'music.localhost',
    'music.localdomain',
    'music.internal',
    'music.lan',
    'music.home',
    'music.home.arpa',
    '1.0.0.127.in-addr.arpa',
    'music.intranet',
    'music.corp',
    'music.invalid',
    'music.example.123',
    'music.example.a1',
    'music.example.c',
    'music.xn--',
    'music.xn---abc',
    'music.xn--abc-',
    'music.example.com,',
    'music..example.com',
    'a-.example.org',
  ])('rejects %s', domain => {
    expect(() => clipDomains(domain)).toThrow(/DNS names/);
  });

  it('keeps passkeys, universal links and App Clip associations on the phone', () => {
    expect(appDomains(['webcredentials:music.example.com', 'applinks:music.example.com'], ['music.example.com']))
      .toEqual(['webcredentials:music.example.com', 'applinks:music.example.com', 'appclips:music.example.com']);
  });

  it('removes stale appclips and clip applinks across incremental domain changes while preserving non-clip entries', () => {
    const initial = appDomains(
      ['webcredentials:auth.example.com', 'applinks:keep.example.net'],
      ['old.example.com'],
    );
    expect(initial).toEqual([
      'webcredentials:auth.example.com',
      'applinks:keep.example.net',
      'appclips:old.example.com',
      'applinks:old.example.com',
    ]);

    const rotated = appDomains(initial, ['new.example.org']);
    expect(rotated).toEqual([
      'webcredentials:auth.example.com',
      'applinks:keep.example.net',
      'appclips:new.example.org',
      'applinks:new.example.org',
    ]);

    expect(appDomains(rotated, [])).toEqual([
      'webcredentials:auth.example.com',
      'applinks:keep.example.net',
    ]);

    // Explicitly declared ios.associatedDomains applinks survive clip rotation/removal.
    const withConfiguredApplink = appDomains(
      ['webcredentials:auth.example.com', 'appclips:old.example.com', 'applinks:old.example.com'],
      [],
      ['applinks:old.example.com'],
    );
    expect(withConfiguredApplink).toEqual([
      'webcredentials:auth.example.com',
      'applinks:old.example.com',
    ]);
  });

  it('preserves quoted Xcode flags, including arrays of inherited conditions', () => {
    expect(compilationConditions()).toBe('"$(inherited) SQUIRMY_APP_CLIP SQUIRMY_GUEST_UI"');
    expect(compilationConditions('"$(inherited) DEBUG"')).toBe('"$(inherited) DEBUG SQUIRMY_APP_CLIP SQUIRMY_GUEST_UI"');
    expect(compilationConditions(['"$(inherited)"', 'DEBUG', 'SQUIRMY_APP_CLIP'])).toBe('"$(inherited) DEBUG SQUIRMY_APP_CLIP SQUIRMY_GUEST_UI"');
  });

  it('uses app-variant display names and falls back to Squirmy', () => {
    expect(clipDisplayName({ name: 'Squirmy Dev' })).toBe('Squirmy Dev');
    expect(clipDisplayName({ name: 'Squirmy', ios: { infoPlist: { CFBundleDisplayName: 'Squirmy Bench' } } })).toBe('Squirmy Bench');
    expect(clipDisplayName({ name: '  ', ios: { infoPlist: { CFBundleDisplayName: '' } } })).toBe('Squirmy');
    expect(clipDisplayName({})).toBe('Squirmy');
    expect(clipInfoPlist({ name: 'Squirmy Dev' }, ['music.example.com']).CFBundleDisplayName).toBe('Squirmy Dev');
  });

  it('compiles shared native views exactly once without linking the phone runtime or watch-only CoverPalette into the Clip', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const sources = guestSources(root);
    const names = sources.map(source => path.basename(source));
    expect(sources.filter(source => !existsSync(path.resolve(root, source)))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining([
      'ListView.swift', 'SongRow.swift', 'BrowseCells.swift', 'PlayingBarsLayerView.swift',
      'PlaybackClock.swift', 'SliderBarView.swift', 'LyricBreaks.swift',
      'ArtTone.swift', 'Backdrop.swift', 'ThumbHash.swift',
    ]));
    expect(names).not.toContain('CoverPalette.swift');
    expect(names.filter(name => /Module\.swift$|^Expo|^BrowseZoom/.test(name))).toEqual([]);
  });

  it('ties the guest-only Clip to the correct phone variant and its exact domains', () => {
    expect(clipEntitlements('com.example.squirmy.dev', ['music.example.com', 'cast.example.org'])).toEqual({
      'com.apple.developer.parent-application-identifiers': ['$(AppIdentifierPrefix)com.example.squirmy.dev'],
      'com.apple.developer.on-demand-install-capable': true,
      'com.apple.developer.associated-domains': ['appclips:music.example.com', 'appclips:cast.example.org'],
    });
  });

  it('never double-quotes already-quoted pbxproj build settings in apple-target', () => {
    expect(quote('"TEAM123456"')).toBe('TEAM123456');
    expect(quote('TEAM123456')).toBe('TEAM123456');
    expect(quote('"26.0"')).toBe('26.0');
    expect(quote('"$(inherited) DEBUG"')).toBe('"$(inherited) DEBUG"');
    expect(quote('"1,2"')).toBe('"1,2"');
    expect(quote(quote('"$(inherited) DEBUG"'))).toBe('"$(inherited) DEBUG"');
    expect(unquote('"foo" "bar"')).toBe('"foo" "bar"');
  });

  it('syncs versions, build settings, plist, entitlements and Swift sources cleanly across incremental prebuilds', async () => {
    const fixture = createFixtureWorkspace();
    try {
      await runPlugin(
        fixture.projectRoot,
        {
          name: 'Squirmy Dev',
          version: '1.0.0',
          ios: {
            bundleIdentifier: 'com.isaacthoman.music.dev',
            buildNumber: '10',
            supportsTablet: true,
          },
        },
        { domains: 'old.example.com' },
      );

      // Re-parsing from disk validates pbxproj grammar (no double-quoted values or syntax errors).
      const firstRawPbx = readFileSync(fixture.pbxprojPath, 'utf8');
      expect(firstRawPbx).not.toContain('""TEAM111111""');
      expect(firstRawPbx).not.toContain('\\"TEAM111111\\"');
      expect(firstRawPbx).not.toContain('\\"26.0\\"');
      expect(firstRawPbx).not.toContain('\\"5.0\\"');

      const firstProject = xcode.project(fixture.pbxprojPath).parseSync();
      const firstClip = findTarget(firstProject, 'SquirmyClip');
      expect(firstClip).not.toBeNull();
      const firstClipConfigs = settingsByConfiguration(firstProject, firstClip!.target.buildConfigurationList);
      expect(String(firstClipConfigs.Debug.MARKETING_VERSION)).toBe('1.0.0');
      expect(String(firstClipConfigs.Debug.CURRENT_PROJECT_VERSION)).toBe('10');
      expect(String(firstClipConfigs.Debug.IPHONEOS_DEPLOYMENT_TARGET)).toBe('26.0');
      expect(String(firstClipConfigs.Debug.DEVELOPMENT_TEAM)).toBe('TEAM111111');
      expect(String(firstClipConfigs.Debug.SWIFT_VERSION)).toBe('5.0');
      expect(String(firstClipConfigs.Debug.PRODUCT_BUNDLE_IDENTIFIER)).toBe('com.isaacthoman.music.dev.Clip');
      expect(firstClipConfigs.Debug.SWIFT_ACTIVE_COMPILATION_CONDITIONS).toBe('"$(inherited) DEBUG SQUIRMY_GUEST_UI"');
      expect(firstClipConfigs.Release.SWIFT_ACTIVE_COMPILATION_CONDITIONS).toBe('"$(inherited) SQUIRMY_GUEST_UI"');

      const firstClipPlist = plist.parse(readFileSync(path.join(fixture.iosRoot, 'SquirmyClip', 'Info.plist'), 'utf8'));
      expect(firstClipPlist.CFBundleDisplayName).toBe('Squirmy Dev');
      expect(firstClipPlist.SquirmyClipDomains).toEqual(['old.example.com']);
      expect(existsSync(path.join(fixture.iosRoot, 'SquirmyClip', 'Clip.xcassets', 'Squirmy.appiconset', 'icon.png'))).toBe(true);

      const firstClipSources = phaseBasenames(firstProject, 'SquirmyClip', 'PBXSourcesBuildPhase');
      expect(firstClipSources).toContain('OldView.swift');
      expect(firstClipSources).toContain('ClipApp.swift');
      expect(firstClipSources).not.toContain('CoverPalette.swift');
      expect(firstClipSources).not.toContain('InstalledRemote.swift');

      const firstAppSources = phaseBasenames(firstProject, 'Squirmy', 'PBXSourcesBuildPhase');
      expect(firstAppSources).toContain('AppDelegate.swift');
      expect(firstAppSources).toContain('OldView.swift');
      expect(firstAppSources).toContain('InstalledRemote.swift');
      expect(firstAppSources).not.toContain('ClipApp.swift');
      expect(firstAppSources).not.toContain('CoverPalette.swift');

      // Simulate a project from an older prebuild: inject a stale CoverPalette.swift file ref
      // into SquirmyClip's group + both targets' Sources phases, update host DEVELOPMENT_TEAM,
      // remove OldView.swift and add NewView.swift, then run an incremental prebuild without --clean.
      const staleRef = 'AAAAAAAAAAAAAAAAAAAAAAAA';
      const staleClipBuildFile = 'BBBBBBBBBBBBBBBBBBBBBBBB';
      const staleAppBuildFile = 'CCCCCCCCCCCCCCCCCCCCCCCC';
      const objects = firstProject.hash.project.objects;
      objects.PBXFileReference[staleRef] = {
        isa: 'PBXFileReference',
        lastKnownFileType: 'sourcecode.swift',
        path: '../../../watch/SquirmyKit/Sources/SquirmyKit/Color/CoverPalette.swift',
        sourceTree: '"<group>"',
      };
      objects.PBXFileReference[`${staleRef}_comment`] = 'CoverPalette.swift';
      findGroup(firstProject, 'SquirmyClip')!.group.children.push({ value: staleRef });
      objects.PBXBuildFile[staleClipBuildFile] = {
        isa: 'PBXBuildFile',
        fileRef: staleRef,
        fileRef_comment: 'CoverPalette.swift',
      };
      objects.PBXBuildFile[`${staleClipBuildFile}_comment`] = 'CoverPalette.swift in Sources';
      objects.PBXBuildFile[staleAppBuildFile] = {
        isa: 'PBXBuildFile',
        fileRef: staleRef,
        fileRef_comment: 'CoverPalette.swift',
      };
      objects.PBXBuildFile[`${staleAppBuildFile}_comment`] = 'CoverPalette.swift in Sources';
      const clipSourcesPhase = firstClip!.target.buildPhases
        .map(({ value }) => objects.PBXSourcesBuildPhase[value] as { files: { value: string; comment: string }[] } | undefined)
        .find(Boolean)!;
      clipSourcesPhase.files.push({ value: staleClipBuildFile, comment: 'CoverPalette.swift in Sources' });
      const hostSourcesPhase = findTarget(firstProject, 'Squirmy')!.target.buildPhases
        .map(({ value }) => objects.PBXSourcesBuildPhase[value] as { files: { value: string; comment: string }[] } | undefined)
        .find(Boolean)!;
      hostSourcesPhase.files.push({ value: staleAppBuildFile, comment: 'CoverPalette.swift in Sources' });
      const updatedPbx = firstProject.writeSync().replaceAll('DEVELOPMENT_TEAM = "TEAM111111";', 'DEVELOPMENT_TEAM = "TEAM222222";');
      writeFileSync(fixture.pbxprojPath, updatedPbx);
      rmSync(path.join(fixture.root, 'clip', 'Views', 'OldView.swift'));
      writeFileSync(path.join(fixture.root, 'clip', 'Views', 'NewView.swift'), 'struct NewView {}\n');

      await runPlugin(
        fixture.projectRoot,
        {
          name: 'Squirmy',
          version: '2.3.4',
          ios: {
            bundleIdentifier: 'com.isaacthoman.squirmy.bench',
            buildNumber: '42',
            deploymentTarget: '26.1',
            supportsTablet: false,
            infoPlist: { CFBundleDisplayName: 'Squirmy Bench' },
          },
        },
        { domains: 'new.example.org' },
      );

      const secondRawPbx = readFileSync(fixture.pbxprojPath, 'utf8');
      expect(secondRawPbx).not.toContain('\\"TEAM222222\\"');
      expect(secondRawPbx).not.toContain('OldView.swift');
      expect(secondRawPbx).not.toContain('CoverPalette.swift');

      const secondProject = xcode.project(fixture.pbxprojPath).parseSync();
      const secondClip = findTarget(secondProject, 'SquirmyClip');
      expect(secondClip).not.toBeNull();
      expect(secondClip!.uuid).toBe(firstClip!.uuid);

      const secondClipConfigs = settingsByConfiguration(secondProject, secondClip!.target.buildConfigurationList);
      for (const configName of ['Debug', 'Release'] as const) {
        expect(String(secondClipConfigs[configName].MARKETING_VERSION)).toBe('2.3.4');
        expect(String(secondClipConfigs[configName].CURRENT_PROJECT_VERSION)).toBe('42');
        expect(String(secondClipConfigs[configName].IPHONEOS_DEPLOYMENT_TARGET)).toBe('26.1');
        expect(String(secondClipConfigs[configName].DEVELOPMENT_TEAM)).toBe('TEAM222222');
        expect(String(secondClipConfigs[configName].PRODUCT_BUNDLE_IDENTIFIER)).toBe('com.isaacthoman.squirmy.bench.Clip');
        expect(String(secondClipConfigs[configName].TARGETED_DEVICE_FAMILY)).toBe('1');
        expect(String(secondClipConfigs[configName].SWIFT_VERSION)).toBe('5.0');
      }

      const secondClipPlist = plist.parse(readFileSync(path.join(fixture.iosRoot, 'SquirmyClip', 'Info.plist'), 'utf8'));
      expect(secondClipPlist.CFBundleDisplayName).toBe('Squirmy Bench');
      expect(secondClipPlist.SquirmyClipDomains).toEqual(['new.example.org']);

      const secondClipEntitlements = plist.parse(
        readFileSync(path.join(fixture.iosRoot, 'SquirmyClip', 'Clip.entitlements'), 'utf8'),
      );
      expect(secondClipEntitlements).toEqual({
        'com.apple.developer.parent-application-identifiers': ['$(AppIdentifierPrefix)com.isaacthoman.squirmy.bench'],
        'com.apple.developer.on-demand-install-capable': true,
        'com.apple.developer.associated-domains': ['appclips:new.example.org'],
      });

      const hostEntitlements = plist.parse(readFileSync(path.join(fixture.appDir, 'Squirmy.entitlements'), 'utf8'));
      expect(hostEntitlements['com.apple.developer.associated-domains']).toEqual([
        'webcredentials:auth.example.com',
        'applinks:keep.example.net',
        'appclips:new.example.org',
        'applinks:new.example.org',
      ]);

      const hostInfo = plist.parse(readFileSync(path.join(fixture.appDir, 'Info.plist'), 'utf8'));
      expect(hostInfo.SquirmyClipDomains).toEqual(['new.example.org']);

      const secondClipSources = phaseBasenames(secondProject, 'SquirmyClip', 'PBXSourcesBuildPhase');
      expect(secondClipSources).toContain('NewView.swift');
      expect(secondClipSources).not.toContain('OldView.swift');
      expect(new Set(secondClipSources).size).toBe(secondClipSources.length);

      const secondAppSources = phaseBasenames(secondProject, 'Squirmy', 'PBXSourcesBuildPhase');
      expect(secondAppSources).toContain('AppDelegate.swift');
      expect(secondAppSources).toContain('NewView.swift');
      expect(secondAppSources).not.toContain('OldView.swift');
      expect(new Set(secondAppSources).size).toBe(secondAppSources.length);

      // Stale file references and build files were pruned; no duplicate group, dependency or embed phase.
      const groupRefs = findGroup(secondProject, 'SquirmyClip')!.group.children.map(({ value }) => {
        const ref = secondProject.hash.project.objects.PBXFileReference[value] as { path?: unknown } | undefined;
        return path.basename(unquote(ref?.path));
      });
      expect(groupRefs).toContain('NewView.swift');
      expect(groupRefs).not.toContain('OldView.swift');
      expect(readFileSync(fixture.pbxprojPath, 'utf8')).not.toContain('OldView.swift');

      const hostTarget = findTarget(secondProject, 'Squirmy')!;
      const clipDeps = (hostTarget.target.dependencies ?? []).filter(
        ({ value }) => (secondProject.hash.project.objects.PBXTargetDependency?.[value] as { target?: string } | undefined)?.target === secondClip!.uuid,
      );
      expect(clipDeps).toHaveLength(1);
      const embedPhases = hostTarget.target.buildPhases.filter(({ value }) => {
        const phase = secondProject.hash.project.objects.PBXCopyFilesBuildPhase?.[value] as { name?: string } | undefined;
        return phase && unquote(phase.name) === 'Embed App Clips';
      });
      expect(embedPhases).toHaveLength(1);

      // Clearing DEVELOPMENT_TEAM on the host removes it from SquirmyClip; re-running is idempotent.
      writeFileSync(
        fixture.pbxprojPath,
        readFileSync(fixture.pbxprojPath, 'utf8').replaceAll('DEVELOPMENT_TEAM = "TEAM222222";', 'DEVELOPMENT_TEAM = "";'),
      );
      await runPlugin(
        fixture.projectRoot,
        {
          name: 'Squirmy',
          version: '2.3.4',
          ios: {
            bundleIdentifier: 'com.isaacthoman.squirmy.bench',
            buildNumber: '42',
            deploymentTarget: '26.1',
            supportsTablet: false,
            infoPlist: { CFBundleDisplayName: 'Squirmy Bench' },
          },
        },
        { domains: 'new.example.org' },
      );

      const thirdProject = xcode.project(fixture.pbxprojPath).parseSync();
      const thirdClipConfigs = settingsByConfiguration(thirdProject, findTarget(thirdProject, 'SquirmyClip')!.target.buildConfigurationList);
      expect(thirdClipConfigs.Debug.DEVELOPMENT_TEAM).toBeUndefined();
      expect(thirdClipConfigs.Release.DEVELOPMENT_TEAM).toBeUndefined();
      expect(phaseBasenames(thirdProject, 'SquirmyClip', 'PBXSourcesBuildPhase')).toEqual(secondClipSources);
      expect(phaseBasenames(thirdProject, 'Squirmy', 'PBXSourcesBuildPhase')).toEqual(secondAppSources);

      // Disabling domains while SquirmyClip target still exists instructs the operator to run --clean.
      await expect(
        runPlugin(
          fixture.projectRoot,
          { name: 'Squirmy', version: '2.3.4', ios: { bundleIdentifier: 'com.isaacthoman.squirmy.bench' } },
          { domains: '' },
        ),
      ).rejects.toThrow(/--clean/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('cleans up host plist and entitlements when domains are empty and no SquirmyClip target exists', async () => {
    const fixture = createFixtureWorkspace();
    try {
      writeFileSync(
        path.join(fixture.appDir, 'Info.plist'),
        plist.build({ CFBundleName: 'Squirmy', SquirmyClipDomains: ['stale.example.com'] }),
      );
      writeFileSync(
        path.join(fixture.appDir, 'Squirmy.entitlements'),
        plist.build({
          'com.apple.developer.associated-domains': [
            'webcredentials:auth.example.com',
            'appclips:stale.example.com',
            'applinks:stale.example.com',
          ],
        }),
      );

      await runPlugin(
        fixture.projectRoot,
        { name: 'Squirmy', version: '1.0.0', ios: { bundleIdentifier: 'com.isaacthoman.squirmy' } },
        { domains: '' },
      );

      const hostInfo = plist.parse(readFileSync(path.join(fixture.appDir, 'Info.plist'), 'utf8'));
      expect(hostInfo.SquirmyClipDomains).toBeUndefined();

      const hostEntitlements = plist.parse(readFileSync(path.join(fixture.appDir, 'Squirmy.entitlements'), 'utf8'));
      expect(hostEntitlements['com.apple.developer.associated-domains']).toEqual(['webcredentials:auth.example.com']);

      // When only clip domains were present, the associated-domains key is removed altogether.
      writeFileSync(
        path.join(fixture.appDir, 'Squirmy.entitlements'),
        plist.build({
          'com.apple.developer.associated-domains': [
            'appclips:stale.example.com',
            'applinks:stale.example.com',
          ],
        }),
      );
      await runPlugin(
        fixture.projectRoot,
        { name: 'Squirmy', version: '1.0.0', ios: { bundleIdentifier: 'com.isaacthoman.squirmy' } },
        { domains: '' },
      );
      const clearedEntitlements = plist.parse(readFileSync(path.join(fixture.appDir, 'Squirmy.entitlements'), 'utf8'));
      expect(clearedEntitlements['com.apple.developer.associated-domains']).toBeUndefined();
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
