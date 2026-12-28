const fs = require('node:fs');
const path = require('node:path');
const { isIP } = require('node:net');
const plist = require('@expo/plist').default;
const { IOSConfig, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins');
const {
  addCopyPhase,
  addTarget,
  findTarget,
  pruneFileReferences,
  settingsByConfiguration,
  syncConfigurations,
  syncGroup,
  syncPhaseFiles,
  unquote,
} = require('../apple-target');

const name = 'SquirmyClip';
const association = 'com.apple.developer.associated-domains';
const product = { type: 'com.apple.product-type.application.on-demand-install-capable', fileType: 'wrapper.application', extension: 'app' };

const LOCAL_HOST_SUFFIXES = new Set([
  'local', 'localhost', 'localdomain', 'internal', 'lan',
  'arpa', 'intranet', 'corp', 'home', 'invalid',
]);
const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_PATTERN = /^(?:[a-z]{2,63}|xn--[a-z0-9](?:[a-z0-9-]{0,57}[a-z0-9])?)$/;

/** Apple requires exact public DNS names in appclips: entries. One host per associated server. */
function clipDomains(value = '') {
  if (!value.trim()) return [];
  const domains = value.split(',').map(domain => domain.trim().toLowerCase());
  for (const domain of domains) {
    const labels = domain.split('.');
    const tld = labels[labels.length - 1];
    if (isIP(domain) || labels.length < 2 || domain.length > 253
      || labels.some(label => !LABEL_PATTERN.test(label))
      || !TLD_PATTERN.test(tld) || LOCAL_HOST_SUFFIXES.has(tld)) {
      throw new Error('SQUIRMY_IOS_APP_CLIP_DOMAINS needs comma-separated public DNS names without a scheme, port, wildcard or path.');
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

function clipDisplayName(config) {
  for (const candidate of [config?.ios?.infoPlist?.CFBundleDisplayName, config?.name]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return 'Squirmy';
}

function clipInfoPlist(config, domains) {
  return {
    CFBundleDevelopmentRegion: '$(DEVELOPMENT_LANGUAGE)',
    CFBundleDisplayName: clipDisplayName(config),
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
  };
}

/**
 * Replaces previously added App Clip associations (`appclips:` and matching clip `applinks:`)
 * with `domains`, while preserving passkeys (`webcredentials:`), unrelated `applinks:`,
 * and any entries declared directly in `ios.associatedDomains`.
 */
function appDomains(existing, domains, configured = []) {
  const configuredSet = new Set(configured.map(entry => String(entry).toLowerCase()));
  const previousClipHosts = new Set(
    existing
      .filter(entry => entry.startsWith('appclips:'))
      .map(entry => entry.slice('appclips:'.length).toLowerCase()),
  );
  const kept = existing.filter(entry => {
    if (entry.startsWith('appclips:')) return false;
    if (entry.startsWith('applinks:')) {
      const host = entry.slice('applinks:'.length).toLowerCase();
      if (previousClipHosts.has(host) && !configuredSet.has(entry.toLowerCase())) return false;
    }
    return true;
  });
  return [...new Set([...kept, ...domains.flatMap(host => [`appclips:${host}`, `applinks:${host}`])])];
}

function compilationConditions(existing = '$(inherited)') {
  const parts = (Array.isArray(existing) ? existing : [existing])
    .flatMap(value => String(value).replace(/^"|"$/g, '').split(/\s+/)).filter(Boolean);
  return `"${[...new Set([...parts, 'SQUIRMY_APP_CLIP', 'SQUIRMY_GUEST_UI'])].join(' ')}"`;
}

function buildClipSettings(mod, key, parent) {
  const debug = /debug/i.test(key);
  const deploymentTarget = unquote(mod.ios?.deploymentTarget ?? parent.IPHONEOS_DEPLOYMENT_TARGET ?? '26.0') || '26.0';
  const marketingVersion = mod.ios?.version ?? mod.version ?? (unquote(parent.MARKETING_VERSION) || '1.0.0');
  const buildNumber = mod.ios?.buildNumber ?? (unquote(parent.CURRENT_PROJECT_VERSION) || '1');
  const swiftVersion = unquote(parent.SWIFT_VERSION) || '5.0';
  const team = unquote(parent.DEVELOPMENT_TEAM).trim();
  return {
    PRODUCT_NAME: '$(TARGET_NAME)',
    PRODUCT_BUNDLE_IDENTIFIER: `${mod.ios.bundleIdentifier}.Clip`,
    SDKROOT: 'iphoneos',
    TARGETED_DEVICE_FAMILY: mod.ios.supportsTablet ? '1,2' : '1',
    IPHONEOS_DEPLOYMENT_TARGET: deploymentTarget,
    MARKETING_VERSION: marketingVersion,
    CURRENT_PROJECT_VERSION: buildNumber,
    ASSETCATALOG_COMPILER_APPICON_NAME: 'Squirmy',
    CODE_SIGN_STYLE: 'Automatic',
    CODE_SIGN_ENTITLEMENTS: `${name}/Clip.entitlements`,
    INFOPLIST_FILE: `${name}/Info.plist`,
    LD_RUNPATH_SEARCH_PATHS: '$(inherited) @executable_path/Frameworks',
    SKIP_INSTALL: 'YES',
    SUPPORTS_MACCATALYST: 'NO',
    // Stay in the host target's Swift 5 language mode: shared UIKit lists/ios/*.swift
    // and clip views do not yet compile under Swift 6 strict concurrency.
    SWIFT_VERSION: swiftVersion,
    SWIFT_ACTIVE_COMPILATION_CONDITIONS: debug ? '$(inherited) DEBUG SQUIRMY_GUEST_UI' : '$(inherited) SQUIRMY_GUEST_UI',
    SWIFT_OPTIMIZATION_LEVEL: debug ? '-Onone' : '-Osize',
    SWIFT_COMPILATION_MODE: debug ? 'singlefile' : 'wholemodule',
    ...(team ? { DEVELOPMENT_TEAM: team } : {}),
  };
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
    ...swiftFiles(`${kit}/Models`),
    // CoverPalette is Apple Watch-only; compile only the color helpers the guest UI uses.
    ...['ArtTone', 'Backdrop', 'ThumbHash'].map(file => `${kit}/Color/${file}.swift`),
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
  config = withEntitlementsPlist(config, mod => {
    const updated = appDomains(mod.modResults[association] ?? [], domains, mod.ios?.associatedDomains ?? []);
    if (updated.length) mod.modResults[association] = updated;
    else delete mod.modResults[association];
    return mod;
  });
  config = withInfoPlist(config, mod => {
    if (domains.length) mod.modResults.SquirmyClipDomains = domains;
    else delete mod.modResults.SquirmyClipDomains;
    return mod;
  });

  return withXcodeProject(config, mod => {
    const project = mod.modResults;
    const existing = findTarget(project, name);
    if (!domains.length) {
      if (existing) throw new Error(`Run prebuild with --clean to remove the ${name} target.`);
      return mod;
    }
    const { projectRoot, platformProjectRoot } = mod.modRequest;
    const folder = path.join(platformProjectRoot, name);
    writeIcon(projectRoot, folder);
    fs.writeFileSync(path.join(folder, 'Clip.entitlements'), plist.build(clipEntitlements(mod.ios.bundleIdentifier, domains)));
    fs.writeFileSync(path.join(folder, 'Info.plist'), plist.build(clipInfoPlist(mod, domains)));

    const app = IOSConfig.XcodeUtils.getApplicationNativeTarget({ project, projectName: IOSConfig.XcodeUtils.getProjectName(projectRoot) });
    const settings = settingsByConfiguration(project, app.target.buildConfigurationList);
    const configurations = {};
    for (const [key, parent] of Object.entries(settings)) {
      parent.SWIFT_ACTIVE_COMPILATION_CONDITIONS = compilationConditions(parent.SWIFT_ACTIVE_COMPILATION_CONDITIONS);
      configurations[key] = buildClipSettings(mod, key, parent);
    }

    // The installed overlay and the Clip use the same client, host views and native UI.
    const relative = file => path.relative(folder, path.resolve(projectRoot, file)).split(path.sep).join('/');
    const shared = guestSources(projectRoot).map(relative);
    const clip = [...shared, relative('../clip/ClipApp.swift'), relative('../clip/PrivacyInfo.xcprivacy'), 'Clip.xcassets'];
    const installed = [...shared, relative('modules/app-clip/InstalledRemote.swift')];
    const { references, previousRefs, staleRefs } = syncGroup(project, name, [...clip, ...installed, 'Info.plist', 'Clip.entitlements']);

    let clipTarget = existing;
    if (clipTarget) {
      syncConfigurations(project, clipTarget.target, configurations, { removeIfMissing: ['DEVELOPMENT_TEAM'] });
    } else {
      clipTarget = addTarget(project, { name, product }, configurations, references, []);
    }

    const objects = project.hash.project.objects;
    const findPhase = (target, isa) => (target.buildPhases ?? []).map(({ value }) => objects[isa]?.[value]).find(Boolean);
    const clipSources = findPhase(clipTarget.target, 'PBXSourcesBuildPhase')
      ?? project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', clipTarget.uuid).buildPhase;
    const clipResources = findPhase(clipTarget.target, 'PBXResourcesBuildPhase')
      ?? project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', clipTarget.uuid).buildPhase;
    syncPhaseFiles(project, references, clip, { Sources: clipSources, Resources: clipResources });

    const appSources = findPhase(app.target, 'PBXSourcesBuildPhase');
    const managedRefs = new Set([...previousRefs, ...references.values()]);
    syncPhaseFiles(project, references, installed, { Sources: appSources }, { managedRefs });
    pruneFileReferences(project, staleRefs);

    const hasDependency = (app.target.dependencies ?? []).some(({ value }) =>
      objects.PBXTargetDependency?.[value]?.target === clipTarget.uuid);
    if (!hasDependency) {
      objects.PBXTargetDependency ??= {};
      objects.PBXContainerItemProxy ??= {};
      project.addTargetDependency(app.uuid, [clipTarget.uuid]);
    }

    const productRef = clipTarget.target.productReference;
    const productName = `${name}.${product.extension}`;
    const hasCopyPhase = (app.target.buildPhases ?? []).some(({ value }) => {
      const phase = objects.PBXCopyFilesBuildPhase?.[value];
      return phase?.files?.some(entry => objects.PBXBuildFile?.[entry.value]?.fileRef === productRef);
    });
    if (!hasCopyPhase) {
      addCopyPhase(project, app, 'Embed App Clips', 16, '"$(CONTENTS_FOLDER_PATH)/AppClips"', [{ productRef, productName }]);
    }
    return mod;
  });
};

module.exports.clipDomains = clipDomains;
module.exports.clipEntitlements = clipEntitlements;
module.exports.clipDisplayName = clipDisplayName;
module.exports.clipInfoPlist = clipInfoPlist;
module.exports.appDomains = appDomains;
module.exports.compilationConditions = compilationConditions;
module.exports.buildClipSettings = buildClipSettings;
module.exports.guestSources = guestSources;
