const fs = require('node:fs');
const path = require('node:path');
const { isIP } = require('node:net');
const plist = require('@expo/plist').default;
const { IOSConfig, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins');
const { addCopyPhase, addFiles, addGroup, addTarget, settingsByConfiguration } = require('../apple-target');

const name = 'SquirmyClip';
const association = 'com.apple.developer.associated-domains';
const product = { type: 'com.apple.product-type.application.on-demand-install-capable', fileType: 'wrapper.application', extension: 'app' };

/** Apple requires exact DNS names in appclips: entries. One host per associated server. */
function clipDomains(value = '') {
  if (!value.trim()) return [];
  const domains = value.split(',').map(domain => domain.trim().toLowerCase());
  for (const domain of domains) {
    const labels = domain.split('.');
    if (isIP(domain) || labels.length < 2 || domain.length > 253
      || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw new Error('SQUIRMY_IOS_APP_CLIP_DOMAINS needs comma-separated DNS names without a scheme, port, wildcard or path.');
    }
  }
  return [...new Set(domains)];
}

function clipEntitlements(bundle, domains) {
  return {
    'com.apple.developer.parent-application-identifiers': [`$(AppIdentifierPrefix)${bundle}`],
    'com.apple.developer.on-demand-install-capable': true,
    [association]: domains.map(host => `appclips:${host}`),
  };
}

function appDomains(existing, domains) {
  return [...new Set([...existing, ...domains.flatMap(host => [`appclips:${host}`, `applinks:${host}`])])];
}

function compilationConditions(existing = '$(inherited)') {
  const parts = (Array.isArray(existing) ? existing : [existing])
    .flatMap(value => String(value).replace(/^"|"$/g, '').split(/\s+/)).filter(Boolean);
  return `"${[...new Set([...parts, 'SQUIRMY_APP_CLIP', 'SQUIRMY_GUEST_UI'])].join(' ')}"`;
}

// Compile only the phone's native renderers. Their Expo adapters, account image
// cache and audio engine belong to the signed-in app's pods, never to a guest.
function guestSources(projectRoot) {
  const swiftFiles = source => fs.readdirSync(path.resolve(projectRoot, source))
    .filter(file => file.endsWith('.swift')).sort().map(file => `${source}/${file}`);
  const kit = '../watch/SquirmyKit/Sources/SquirmyKit';
  return [
    ...swiftFiles('../clip/Remote'), ...swiftFiles('../clip/Views'),
    ...[
      'BrowseCells', 'BrowseCovers', 'BrowseFields', 'BrowseMetrics', 'BrowseModels',
      'Cells', 'ListArtwork', 'ListMetrics', 'ListModels', 'ListMoves', 'ListRegistry',
      'ListSlots', 'ListView', 'Marks', 'Menus', 'PinnedListLayout', 'SongRow',
    ].map(file => `modules/lists/ios/${file}.swift`),
    'modules/audio-engine/core/Sources/SquirmyAudioCore/PlayingBarsMotion.swift',
    'modules/audio-engine/ios/PlayingBarsLayerView.swift',
    ...['PlaybackClock', 'SliderBarView', 'LyricBreaks'].map(file => `modules/now-playing/ios/${file}.swift`),
    ...swiftFiles(`${kit}/Models`), ...swiftFiles(`${kit}/Color`),
    ...['Session/Reducer', 'Session/Sleep', 'Support/Format'].map(file => `${kit}/${file}.swift`),
  ];
}

// The full layered icon is several megabytes. Reuse its single-size rendition
// for the smaller download a guest opens from a QR code.
function writeIcon(projectRoot, folder) {
  const assets = path.join(folder, 'Clip.xcassets');
  const icon = path.join(assets, 'Squirmy.appiconset');
  fs.mkdirSync(icon, { recursive: true });
  const info = { author: 'xcode', version: 1 };
  fs.writeFileSync(path.join(assets, 'Contents.json'), JSON.stringify({ info }));
  fs.writeFileSync(path.join(icon, 'Contents.json'), JSON.stringify({
    info, images: [{ idiom: 'universal', platform: 'ios', size: '1024x1024', filename: 'icon.png' }],
  }));
  fs.copyFileSync(path.join(projectRoot, 'assets', 'icon.png'), path.join(icon, 'icon.png'));
}

module.exports = (config, options = {}) => {
  const domains = clipDomains(options.domains);
  if (domains.length) {
    config = withEntitlementsPlist(config, mod => {
      mod.modResults[association] = appDomains(mod.modResults[association] ?? [], domains);
      return mod;
    });
    config = withInfoPlist(config, mod => {
      mod.modResults.SquirmyClipDomains = domains;
      return mod;
    });
  }

  return withXcodeProject(config, mod => {
    const project = mod.modResults;
    const existing = project.pbxTargetByName(name);
    if (!domains.length) {
      if (existing) throw new Error(`Run prebuild with --clean to remove the ${name} target.`);
      return mod;
    }
    const { projectRoot, platformProjectRoot } = mod.modRequest;
    const folder = path.join(platformProjectRoot, name);
    writeIcon(projectRoot, folder);
    fs.writeFileSync(path.join(folder, 'Clip.entitlements'), plist.build(clipEntitlements(mod.ios.bundleIdentifier, domains)));
    fs.writeFileSync(path.join(folder, 'Info.plist'), plist.build({
      CFBundleDevelopmentRegion: '$(DEVELOPMENT_LANGUAGE)',
      CFBundleDisplayName: mod.name,
      CFBundleExecutable: '$(EXECUTABLE_NAME)',
      CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
      CFBundleInfoDictionaryVersion: '6.0',
      CFBundleName: '$(PRODUCT_NAME)',
      CFBundlePackageType: '$(PRODUCT_BUNDLE_PACKAGE_TYPE)',
      CFBundleShortVersionString: '$(MARKETING_VERSION)',
      CFBundleVersion: '$(CURRENT_PROJECT_VERSION)',
      // As in the app: without it an iPhone caps every animation here at 60 fps.
      CADisableMinimumFrameDurationOnPhone: true,
      ITSAppUsesNonExemptEncryption: false,
      UILaunchScreen: {},
      UISupportedInterfaceOrientations: ['UIInterfaceOrientationPortrait'],
      'UISupportedInterfaceOrientations~ipad': ['UIInterfaceOrientationPortrait', 'UIInterfaceOrientationPortraitUpsideDown', 'UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'],
      NSAppClip: { NSAppClipRequestEphemeralUserNotification: false, NSAppClipRequestLocationConfirmation: false },
      SquirmyClipDomains: domains,
    }));
    if (existing) return mod;

    const app = IOSConfig.XcodeUtils.getApplicationNativeTarget({ project, projectName: IOSConfig.XcodeUtils.getProjectName(projectRoot) });
    const settings = settingsByConfiguration(project, app.target.buildConfigurationList);
    const configurations = {};
    for (const [key, parent] of Object.entries(settings)) {
      const debug = /debug/i.test(key);
      parent.SWIFT_ACTIVE_COMPILATION_CONDITIONS = compilationConditions(parent.SWIFT_ACTIVE_COMPILATION_CONDITIONS);
      configurations[key] = {
        PRODUCT_NAME: '$(TARGET_NAME)',
        PRODUCT_BUNDLE_IDENTIFIER: `${mod.ios.bundleIdentifier}.Clip`,
        SDKROOT: 'iphoneos',
        TARGETED_DEVICE_FAMILY: mod.ios.supportsTablet ? '1,2' : '1',
        IPHONEOS_DEPLOYMENT_TARGET: mod.ios?.deploymentTarget ?? parent.IPHONEOS_DEPLOYMENT_TARGET ?? '26.0',
        MARKETING_VERSION: mod.version,
        CURRENT_PROJECT_VERSION: mod.ios.buildNumber ?? '1',
        ASSETCATALOG_COMPILER_APPICON_NAME: 'Squirmy',
        CODE_SIGN_STYLE: 'Automatic',
        CODE_SIGN_ENTITLEMENTS: `${name}/Clip.entitlements`,
        INFOPLIST_FILE: `${name}/Info.plist`,
        LD_RUNPATH_SEARCH_PATHS: '$(inherited) @executable_path/Frameworks',
        SKIP_INSTALL: 'YES',
        SUPPORTS_MACCATALYST: 'NO',
        SWIFT_VERSION: '5.0',
        SWIFT_ACTIVE_COMPILATION_CONDITIONS: debug ? '$(inherited) DEBUG SQUIRMY_GUEST_UI' : '$(inherited) SQUIRMY_GUEST_UI',
        SWIFT_OPTIMIZATION_LEVEL: debug ? '-Onone' : '-Osize',
        SWIFT_COMPILATION_MODE: debug ? 'singlefile' : 'wholemodule',
        ...(parent.DEVELOPMENT_TEAM ? { DEVELOPMENT_TEAM: parent.DEVELOPMENT_TEAM } : {}),
      };
    }

    // The installed overlay and the Clip use the same client, host views and native UI.
    const relative = file => path.relative(folder, path.resolve(projectRoot, file));
    const shared = guestSources(projectRoot).map(relative);
    const clip = [...shared, relative('../clip/ClipApp.swift'), relative('../clip/PrivacyInfo.xcprivacy'), 'Clip.xcassets'];
    const installed = [...shared, relative('modules/app-clip/InstalledRemote.swift')];
    const files = addGroup(project, name, [...clip, ...installed, 'Info.plist', 'Clip.entitlements']);
    const target = addTarget(project, { name, product }, configurations, files, clip);
    const objects = project.hash.project.objects;
    const sourcePhase = app.target.buildPhases.map(({ value }) => objects.PBXSourcesBuildPhase[value]).find(Boolean);
    addFiles(project, files, installed, { Sources: sourcePhase });
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    project.addTargetDependency(app.uuid, [target.uuid]);
    addCopyPhase(project, app, 'Embed App Clips', 16, '"$(CONTENTS_FOLDER_PATH)/AppClips"', [target]);
    return mod;
  });
};

module.exports.clipDomains = clipDomains;
module.exports.clipEntitlements = clipEntitlements;
module.exports.appDomains = appDomains;
module.exports.compilationConditions = compilationConditions;
module.exports.guestSources = guestSources;
