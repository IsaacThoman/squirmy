const fs = require('node:fs');
const path = require('node:path');
const { findTarget } = require('../apple-target');
const { IOSConfig, withAppDelegate, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins');

/**
 * Squirmy outside the app on iOS: App Intents for Siri, Shortcuts, Spotlight and the widgets'
 * buttons, compiled into the app target (the App Intents metadata processor reads only the
 * app's own Swift, not a pod's static library), SiriKit media intents for Lock Screen and Control
 * Center suggestions, and a WidgetKit extension with the Home Screen and Lock Screen widgets and
 * the Live Activity. Both read what the app writes in one App Group container, `group.<bundle id>`.
 *
 * `widgets: false` builds the app without the extension and the App Group, for a team whose
 * provisioning profiles do not have the App Group yet; Siri and Shortcuts still work.
 * `siri: false` leaves out the SiriKit entitlement and `INPlayMediaIntent` handler for profiles
 * without the Siri capability.
 */

const appGroupKey = 'SquirmyAppGroup';
const schemeKey = 'SquirmyURLScheme';
const groupEntitlement = 'com.apple.security.application-groups';
const siriEntitlement = 'com.apple.developer.siri';
const playMedia = 'INPlayMediaIntent';
const musicCategory = 'INMediaCategoryMusic';
const siriUsage = 'Play music from your Squirmy library with Siri.';
const extensionName = 'SquirmyWidgets';
const sceneOriginal = 'class SceneDelegate: ExpoAppSceneDelegate {';
const sceneReplacement = 'class SceneDelegate: SquirmySceneDelegate {';
const appDelegateMarker = 'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {';
const mediaHandlerMethod = `${appDelegateMarker}
  func application(_ application: UIApplication, handlerFor intent: INIntent) -> Any? {
    guard intent is INPlayMediaIntent else { return nil }
    return SquirmyMediaIntentHandler()
  }
`;

/** Swift each target compiles, from this module's folders. */
const sources = {
  // The app target: its own files, the intents the widgets' buttons share, and the snapshot model.
  app: ['app', 'intents', 'shared'],
  widgets: ['widgets', 'intents', 'shared'],
};

const swiftIn = folder => fs.readdirSync(path.join(__dirname, folder)).filter(name => name.endsWith('.swift')).sort();

const appGroupOf = config => `group.${config.ios.bundleIdentifier}`;

module.exports = (config, { widgets = true, siri = true } = {}) => {
  config = withEntitlementsPlist(config, mod => {
    const groups = (mod.modResults[groupEntitlement] ?? []).filter(group => group !== appGroupOf(mod));
    if (widgets) groups.push(appGroupOf(mod));
    if (groups.length) mod.modResults[groupEntitlement] = groups;
    else delete mod.modResults[groupEntitlement];
    if (siri) mod.modResults[siriEntitlement] = true;
    else delete mod.modResults[siriEntitlement];
    return mod;
  });

  config = withInfoPlist(config, mod => {
    const plist = mod.modResults;
    if (widgets) {
      plist[appGroupKey] = appGroupOf(mod);
      // Updated from the app while it runs; nothing is pushed from the server.
      plist.NSSupportsLiveActivities = true;
    } else {
      delete plist[appGroupKey];
      delete plist.NSSupportsLiveActivities;
    }
    if (siri) {
      plist.NSSiriUsageDescription ??= siriUsage;
      plist.INIntentsSupported = [...new Set([...(plist.INIntentsSupported ?? []), playMedia])];
      plist.INSupportedMediaCategories = [...new Set([...(plist.INSupportedMediaCategories ?? []), musicCategory])];
    } else {
      const remove = (key, value) => {
        const remaining = plist[key]?.filter(entry => entry !== value);
        if (remaining?.length) plist[key] = remaining;
        else delete plist[key];
      };
      if (plist.NSSiriUsageDescription === siriUsage) delete plist.NSSiriUsageDescription;
      remove('INIntentsSupported', playMedia);
      remove('INSupportedMediaCategories', musicCategory);
    }
    return mod;
  });

  config = withAppDelegate(config, mod => {
    const appDelegate = mod.modResults;
    // app.config.js enables Siri for every CarPlay build. One handler owns both routes,
    // including incremental prebuilds that still have the old CarPlay-only handler.
    const legacy = mediaHandlerMethod.replace('SquirmyMediaIntentHandler()', 'SquirmyPlayMediaIntentHandler()');
    appDelegate.contents = appDelegate.contents.replace(legacy, mediaHandlerMethod);
    if (siri) {
      if (appDelegate.language !== 'swift' || !appDelegate.contents.includes(appDelegateMarker)) {
        throw new Error('Squirmy’s media suggestions could not find Expo’s generated app delegate.');
      }
      if (!appDelegate.contents.includes('handlerFor intent: INIntent')) {
        if (!/^import Intents$/m.test(appDelegate.contents)) {
          appDelegate.contents = `import Intents\n${appDelegate.contents}`;
        }
        appDelegate.contents = appDelegate.contents.replace(appDelegateMarker, mediaHandlerMethod);
      }
    } else if (appDelegate.contents.includes(mediaHandlerMethod)) {
      appDelegate.contents = appDelegate.contents
        .replace(/^import Intents\n/m, '')
        .replace(mediaHandlerMethod, appDelegateMarker);
    }
    return mod;
  });

  return withXcodeProject(config, mod => {
    const project = mod.modResults;
    const sourceRoot = IOSConfig.Paths.getSourceRoot(mod.modRequest.projectRoot);
    const groupName = path.basename(sourceRoot);
    const iosRoot = path.dirname(sourceRoot);
    const app = findTarget(project, groupName);
    if (!app) throw new Error(`Could not find the ${groupName} app target.`);

    // React Native starts once per process: in the phone's window, or without one when Siri,
    // Shortcuts or a widget launches the app in the background (`SquirmySceneDelegate`).
    const sceneDelegatePath = path.join(sourceRoot, 'SceneDelegate.swift');
    const sceneDelegate = fs.readFileSync(sceneDelegatePath, 'utf8');
    if (!sceneDelegate.includes(sceneOriginal) && !sceneDelegate.includes(sceneReplacement)) {
      throw new Error('Squirmy’s App Intents could not find Expo’s generated scene delegate.');
    }
    fs.writeFileSync(sceneDelegatePath, sceneDelegate.replace(sceneOriginal, sceneReplacement));

    for (const folder of sources.app) {
      for (const name of swiftIn(folder)) {
        fs.copyFileSync(path.join(__dirname, folder, name), path.join(sourceRoot, name));
        const filepath = path.posix.join(groupName, name);
        if (!project.hasFile(filepath)) {
          IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath, groupName, project, targetUuid: app.uuid });
        }
      }
    }

    const existing = findExtensionTarget(project);
    if (!widgets) {
      if (existing) throw new Error(`Run prebuild with --clean to remove the ${extensionName} target.`);
      return mod;
    }
    writeExtensionFiles(path.join(iosRoot, extensionName), mod);
    const target = existing ?? addExtensionTarget(project, mod);
    syncExtensionTarget(project, target, mod, app);
    return mod;
  });
};

/** The extension's folder in `ios/`: its Swift, Info.plist and entitlements, written again on every prebuild. */
function writeExtensionFiles(folder, mod) {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  for (const source of sources.widgets) {
    for (const name of swiftIn(source)) fs.copyFileSync(path.join(__dirname, source, name), path.join(folder, name));
  }
  const rawScheme = Array.isArray(mod.scheme) ? mod.scheme[0] : mod.scheme;
  const scheme = typeof rawScheme === 'string' && rawScheme.trim() ? rawScheme.trim() : 'squirmy';
  fs.writeFileSync(path.join(folder, 'Info.plist'), plist({
    CFBundleDevelopmentRegion: '$(DEVELOPMENT_LANGUAGE)',
    CFBundleDisplayName: mod.name,
    CFBundleExecutable: '$(EXECUTABLE_NAME)',
    CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: '$(PRODUCT_NAME)',
    CFBundlePackageType: '$(PRODUCT_BUNDLE_PACKAGE_TYPE)',
    // Follow the target's build settings so Xcode/EAS version bumps never drift from the app.
    CFBundleShortVersionString: '$(MARKETING_VERSION)',
    CFBundleVersion: '$(CURRENT_PROJECT_VERSION)',
    NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' },
    [appGroupKey]: appGroupOf(mod),
    [schemeKey]: scheme,
  }));
  fs.writeFileSync(path.join(folder, `${extensionName}.entitlements`), plist({ [groupEntitlement]: [appGroupOf(mod)] }));
  // The worm, for the widgets with nothing to show and the Live Activity.
  fs.cpSync(path.join(__dirname, 'widgets', 'Assets.xcassets'), path.join(folder, 'Assets.xcassets'), { recursive: true });
  // Provide Squirmy's brand purple as AccentColor so .tint / .accentColor in widgets match the app.
  const accentDir = path.join(folder, 'Assets.xcassets', 'AccentColor.colorset');
  fs.mkdirSync(accentDir, { recursive: true });
  fs.writeFileSync(path.join(accentDir, 'Contents.json'), JSON.stringify({
    colors: [
      {
        color: { 'color-space': 'srgb', components: { alpha: '1.000', blue: '0.706', green: '0.384', red: '0.471' } },
        idiom: 'universal',
      },
      {
        appearances: [{ appearance: 'luminosity', value: 'dark' }],
        color: { 'color-space': 'srgb', components: { alpha: '1.000', blue: '0.878', green: '0.549', red: '0.616' } },
        idiom: 'universal',
      },
    ],
    info: { author: 'xcode', version: 1 },
  }, null, 2));
}

function unquote(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/^"(.*)"$/, '$1');
}

function quoteBuildSetting(value) {
  const str = String(value);
  return /^[A-Za-z0-9._]+$/.test(str) ? str : `"${str.replace(/"/g, '\\"')}"`;
}

function findExtensionTarget(project) {
  const nativeTargets = project.hash.project.objects.PBXNativeTarget ?? {};
  for (const [uuid, target] of Object.entries(nativeTargets)) {
    if (typeof target === 'object' && unquote(target.name) === extensionName) {
      return { uuid, pbxNativeTarget: target };
    }
  }
  return null;
}

/**
 * Adds the extension target shell: the product reference, the app's dependency on it,
 * and its copy phase into `PlugIns/`. Sources, resources and build settings are synced
 * by `syncExtensionTarget` for both new and existing targets.
 */
function addExtensionTarget(project, mod) {
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const bundleId = `${mod.ios.bundleIdentifier}.widgets`;
  const target = project.addTarget(extensionName, 'app_extension', extensionName, bundleId);

  // `addTarget` names the product after the target, without the `.appex` an extension needs.
  const productRef = target.pbxNativeTarget.productReference;
  const product = objects.PBXFileReference[productRef];
  product.path = `"${extensionName}.appex"`;
  delete product.name;
  // The writer prints undefined fields as `undefined`.
  for (const key of Object.keys(product)) if (product[key] === undefined) delete product[key];
  objects.PBXFileReference[`${productRef}_comment`] = `${extensionName}.appex`;
  for (const [key, file] of Object.entries(objects.PBXBuildFile)) {
    if (typeof file === 'object' && file.fileRef === productRef) {
      file.fileRef_comment = `${extensionName}.appex`;
      objects.PBXBuildFile[`${key}_comment`] = `${extensionName}.appex in Embed Foundation Extensions`;
    }
  }
  for (const [key, phase] of Object.entries(objects.PBXCopyFilesBuildPhase)) {
    if (typeof phase === 'object' && phase.files.some(file => objects.PBXBuildFile[file.value]?.fileRef === productRef)) {
      phase.name = '"Embed Foundation Extensions"';
      objects.PBXCopyFilesBuildPhase[`${key}_comment`] = 'Embed Foundation Extensions';
      // Re-signed with the app; the extension is code that runs on its own.
      for (const file of phase.files) objects.PBXBuildFile[file.value].settings = { ATTRIBUTES: ['RemoveHeadersOnCopy'] };
    }
  }

  const group = project.addPbxGroup([], extensionName, extensionName);
  const mainGroup = objects.PBXProject[project.hash.project.rootObject].mainGroup;
  objects.PBXGroup[mainGroup].children.push({ value: group.uuid, comment: extensionName });

  project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', target.uuid);
  project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
  project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);

  return target;
}

/**
 * Keeps the extension target's files, resource catalog, and build settings in sync on
 * both clean and incremental prebuilds so version numbers, accent colors, and new files
 * never drift from the app target.
 */
function syncExtensionTarget(project, target, mod, app) {
  const objects = project.hash.project.objects;
  const bundleId = `${mod.ios.bundleIdentifier}.widgets`;

  let groupEntry = Object.entries(objects.PBXGroup ?? {}).find(
    ([, g]) => typeof g === 'object' && (unquote(g.name) === extensionName || unquote(g.path) === extensionName),
  );
  if (!groupEntry) {
    const added = project.addPbxGroup([], extensionName, extensionName);
    const mainGroup = objects.PBXProject[project.hash.project.rootObject].mainGroup;
    objects.PBXGroup[mainGroup].children.push({ value: added.uuid, comment: extensionName });
    groupEntry = [added.uuid, added.pbxGroup];
  }
  const children = groupEntry[1].children;

  const findPhase = isa => {
    const phaseRefs = target.pbxNativeTarget.buildPhases ?? [];
    for (const ref of phaseRefs) {
      const phase = objects[isa]?.[ref.value];
      if (phase) return phase;
    }
    return null;
  };
  const sourcesPhase = findPhase('PBXSourcesBuildPhase')
    ?? project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', target.uuid).buildPhase;
  const resourcesPhase = findPhase('PBXResourcesBuildPhase')
    ?? project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid).buildPhase;

  const existingFileRefByPath = new Map();
  for (const child of children) {
    const refObj = objects.PBXFileReference?.[child.value];
    if (refObj) existingFileRefByPath.set(unquote(refObj.path), child.value);
  }
  const phaseHasFileRef = (phase, fileRef) => phase.files.some(
    entry => objects.PBXBuildFile?.[entry.value]?.fileRef === fileRef,
  );

  const swiftFiles = [...new Set(sources.widgets.flatMap(swiftIn))];
  for (const name of [...swiftFiles, 'Assets.xcassets', 'Info.plist', `${extensionName}.entitlements`]) {
    let ref = existingFileRefByPath.get(name);
    if (!ref) {
      ref = project.generateUuid();
      const type = name.endsWith('.swift')
        ? 'sourcecode.swift'
        : name.endsWith('.xcassets')
          ? 'folder.assetcatalog'
          : name.endsWith('.plist')
            ? 'text.plist.xml'
            : 'text.plist.entitlements';
      objects.PBXFileReference[ref] = { isa: 'PBXFileReference', lastKnownFileType: type, path: `"${name}"`, sourceTree: '"<group>"' };
      objects.PBXFileReference[`${ref}_comment`] = name;
      children.push({ value: ref, comment: name });
      existingFileRefByPath.set(name, ref);
    }
    if (name.endsWith('.swift') && !phaseHasFileRef(sourcesPhase, ref)) {
      const buildFile = project.generateUuid();
      objects.PBXBuildFile[buildFile] = { isa: 'PBXBuildFile', fileRef: ref, fileRef_comment: name };
      objects.PBXBuildFile[`${buildFile}_comment`] = `${name} in Sources`;
      sourcesPhase.files.push({ value: buildFile, comment: `${name} in Sources` });
    } else if (name.endsWith('.xcassets') && !phaseHasFileRef(resourcesPhase, ref)) {
      const buildFile = project.generateUuid();
      objects.PBXBuildFile[buildFile] = { isa: 'PBXBuildFile', fileRef: ref, fileRef_comment: name };
      objects.PBXBuildFile[`${buildFile}_comment`] = `${name} in Resources`;
      resourcesPhase.files.push({ value: buildFile, comment: `${name} in Resources` });
    }
  }

  const appSettings = buildSettingsOf(project, app.target.buildConfigurationList);
  const configurationList = objects.XCConfigurationList[target.pbxNativeTarget.buildConfigurationList];
  for (const { value } of configurationList.buildConfigurations) {
    const configuration = objects.XCBuildConfiguration[value];
    const configName = unquote(configuration.name);
    const appConfig = appSettings[configuration.name] ?? appSettings[configName] ?? {};
    const marketingVersion = mod.ios?.version ?? mod.version ?? unquote(appConfig.MARKETING_VERSION) ?? '1.0.0';
    const buildNumber = mod.ios?.buildNumber ?? unquote(appConfig.CURRENT_PROJECT_VERSION) ?? '1';
    Object.assign(configuration.buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES',
      ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME: 'AccentColor',
      CODE_SIGN_ENTITLEMENTS: `"${extensionName}/${extensionName}.entitlements"`,
      CODE_SIGN_STYLE: 'Automatic',
      CURRENT_PROJECT_VERSION: quoteBuildSetting(buildNumber),
      GENERATE_INFOPLIST_FILE: 'NO',
      INFOPLIST_FILE: `"${extensionName}/Info.plist"`,
      IPHONEOS_DEPLOYMENT_TARGET: quoteBuildSetting(mod.ios?.deploymentTarget ?? unquote(appConfig.IPHONEOS_DEPLOYMENT_TARGET) ?? '26.0'),
      LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
      MARKETING_VERSION: quoteBuildSetting(marketingVersion),
      PRODUCT_BUNDLE_IDENTIFIER: `"${bundleId}"`,
      PRODUCT_NAME: '"$(TARGET_NAME)"',
      SDKROOT: 'iphoneos',
      SKIP_INSTALL: 'YES',
      SUPPORTS_MACCATALYST: 'NO',
      // The playback intents compile here too, for the widgets' buttons, but run in the app.
      SWIFT_ACTIVE_COMPILATION_CONDITIONS: /debug/i.test(String(configName)) ? '"DEBUG SQUIRMY_WIDGETS"' : 'SQUIRMY_WIDGETS',
      SWIFT_EMIT_LOC_STRINGS: 'YES',
      SWIFT_VERSION: '5.9',
      TARGETED_DEVICE_FAMILY: '"1,2"',
      ...(appConfig.DEVELOPMENT_TEAM ? { DEVELOPMENT_TEAM: appConfig.DEVELOPMENT_TEAM } : {}),
    });
    delete configuration.buildSettings.GCC_PREPROCESSOR_DEFINITIONS;
  }
}

function buildSettingsOf(project, listId) {
  const objects = project.hash.project.objects;
  return Object.fromEntries(objects.XCConfigurationList[listId].buildConfigurations.map(({ value }) => {
    const configuration = objects.XCBuildConfiguration[value];
    return [configuration.name, configuration.buildSettings];
  }));
}

function plist(value) {
  const encode = (item, indent) => {
    const pad = '  '.repeat(indent);
    if (Array.isArray(item)) return `${pad}<array>\n${item.map(entry => encode(entry, indent + 1)).join('')}${pad}</array>\n`;
    if (typeof item === 'boolean') return `${pad}<${item}/>\n`;
    if (typeof item === 'object') {
      return `${pad}<dict>\n${Object.entries(item).map(([key, entry]) => `${pad}  <key>${escape(key)}</key>\n${encode(entry, indent + 1)}`).join('')}${pad}</dict>\n`;
    }
    return `${pad}<string>${escape(String(item))}</string>\n`;
  };
  const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${encode(value, 0)}</plist>\n`;
}
