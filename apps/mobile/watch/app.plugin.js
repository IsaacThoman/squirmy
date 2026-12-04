const fs = require('node:fs');
const path = require('node:path');
const { IOSConfig, withXcodeProject } = require('expo/config-plugins');

const targetName = 'SquirmyWatch';
const assetCatalog = 'Assets.xcassets';
const plistName = 'Info.plist';

module.exports = (config, { enabled = true } = {}) => withXcodeProject(config, mod => {
  const { projectRoot, platformProjectRoot } = mod.modRequest;
  const project = mod.modResults;
  const existingId = project.findTargetKey(targetName) ?? project.findTargetKey(`"${targetName}"`);
  const existing = project.pbxNativeTargetSection()[existingId];
  if (!enabled) {
    if (existing) throw new Error(`Run prebuild with --clean to remove the ${targetName} target.`);
    return mod;
  }

  const swift = fs.readdirSync(__dirname, { recursive: true })
    .filter(name => !name.startsWith('tests/') && name.endsWith('.swift'))
    .sort();
  writeWatchFiles(path.join(platformProjectRoot, targetName), projectRoot, swift);

  const app = IOSConfig.XcodeUtils.getApplicationNativeTarget({
    project,
    projectName: IOSConfig.XcodeUtils.getProjectName(projectRoot),
  });
  const target = existing ?? addWatchTarget(project, app.uuid);
  configure(project, target, app.target, mod);
  updateSources(project, target, swift);
  return mod;
});

function writeWatchFiles(folder, projectRoot, swift) {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  for (const name of [...swift, plistName]) {
    const destination = path.join(folder, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(__dirname, name), destination);
  }

  const catalog = path.join(folder, assetCatalog);
  fs.cpSync(path.join(__dirname, assetCatalog), catalog, { recursive: true });
  fs.copyFileSync(path.join(projectRoot, 'assets', 'icon.png'), path.join(catalog, 'AppIcon.appiconset', 'AppIcon.png'));
}

function addWatchTarget(project, appId) {
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  // The single-target watchOS app is an executable application. The legacy watch2_app product
  // type produces an app wrapper for a separate WatchKit extension.
  const { uuid, pbxNativeTarget: target } = project.addTarget(targetName, 'application', targetName);
  target.name = targetName;
  objects.PBXNativeTarget[`${uuid}_comment`] = targetName;
  const productRef = target.productReference;
  const productName = `${targetName}.app`;
  const product = objects.PBXFileReference[productRef];
  product.path = `"${productName}"`;
  delete product.name;
  for (const key of Object.keys(product)) if (product[key] === undefined) delete product[key];
  objects.PBXFileReference[`${productRef}_comment`] = productName;

  const { buildPhase: embed } = project.addBuildPhase(
    [], 'PBXCopyFilesBuildPhase', 'Embed Watch Content', appId, 'watch2_app', '"$(CONTENTS_FOLDER_PATH)/Watch"',
  );
  const productBuildFile = Object.keys(objects.PBXBuildFile)
    .find(key => objects.PBXBuildFile[key]?.fileRef === productRef);
  const embedComment = `${productName} in Embed Watch Content`;
  Object.assign(objects.PBXBuildFile[productBuildFile], {
    fileRef_comment: productName, settings: { ATTRIBUTES: ['RemoveHeadersOnCopy'] },
  });
  objects.PBXBuildFile[`${productBuildFile}_comment`] = embedComment;
  embed.files.push({ value: productBuildFile, comment: embedComment });

  const group = project.addPbxGroup([], targetName, targetName);
  const root = objects.PBXProject[project.hash.project.rootObject];
  objects.PBXGroup[root.mainGroup].children.push({ value: group.uuid, comment: targetName });
  project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', uuid);
  project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', uuid);
  const { buildPhase: resources } = project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', uuid);
  addFile(project, group.pbxGroup, plistName, 'text.plist.xml');
  addFile(project, group.pbxGroup, assetCatalog, 'folder.assetcatalog', resources, 'Resources');

  return target;
}

function configure(project, target, app, config) {
  const { XCConfigurationList, XCBuildConfiguration } = project.hash.project.objects;
  const settingsOf = nativeTarget => XCConfigurationList[nativeTarget.buildConfigurationList].buildConfigurations
    .map(({ value }) => XCBuildConfiguration[value]);
  const teamByConfiguration = new Map(settingsOf(app).map(({ name, buildSettings }) => [name, buildSettings.DEVELOPMENT_TEAM]));
  for (const { name, buildSettings } of settingsOf(target)) {
    const team = teamByConfiguration.get(name);
    Object.assign(buildSettings, {
      ASSETCATALOG_COMPILER_APPICON_NAME: 'AppIcon',
      CODE_SIGN_STYLE: 'Automatic',
      CURRENT_PROJECT_VERSION: config.ios.buildNumber ?? '1',
      GENERATE_INFOPLIST_FILE: 'YES',
      INFOPLIST_FILE: `"${targetName}/${plistName}"`,
      INFOPLIST_KEY_CFBundleDisplayName: `"${config.name}"`,
      INFOPLIST_KEY_WKCompanionAppBundleIdentifier: config.ios.bundleIdentifier,
      LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks"',
      MARKETING_VERSION: config.version,
      PRODUCT_BUNDLE_IDENTIFIER: `${config.ios.bundleIdentifier}.watchkitapp`,
      SDKROOT: 'watchos',
      SKIP_INSTALL: 'YES',
      SUPPORTED_PLATFORMS: '"watchos watchsimulator"',
      SWIFT_ACTIVE_COMPILATION_CONDITIONS: name === 'Debug' ? 'DEBUG' : '""',
      SWIFT_VERSION: '5.0',
      TARGETED_DEVICE_FAMILY: '4',
      WATCHOS_DEPLOYMENT_TARGET: '10.0',
      ...(team ? { DEVELOPMENT_TEAM: team } : {}),
    });
    if (!team) delete buildSettings.DEVELOPMENT_TEAM;
    delete buildSettings.GCC_PREPROCESSOR_DEFINITIONS;
  }
}

function updateSources(project, target, swift) {
  const { PBXBuildFile, PBXFileReference, PBXSourcesBuildPhase } = project.hash.project.objects;
  const group = project.pbxGroupByName(targetName);
  const sources = target.buildPhases.map(phase => PBXSourcesBuildPhase[phase.value]).find(Boolean);

  // Reconcile the generated target on prebuild so adding, moving or removing Swift files does
  // not leave stale references or duplicate compile entries.
  const obsoleteRefs = new Set();
  for (const { value } of sources.files) {
    obsoleteRefs.add(PBXBuildFile[value].fileRef);
    delete PBXBuildFile[value];
    delete PBXBuildFile[`${value}_comment`];
  }
  for (const ref of obsoleteRefs) {
    delete PBXFileReference[ref];
    delete PBXFileReference[`${ref}_comment`];
  }
  group.children = group.children.filter(child => !obsoleteRefs.has(child.value));
  sources.files = [];
  for (const name of swift) addFile(project, group, name, 'sourcecode.swift', sources, 'Sources');
}

function addFile(project, group, name, type, phase, phaseName) {
  const { PBXFileReference, PBXBuildFile } = project.hash.project.objects;
  const ref = project.generateUuid();
  const basename = path.basename(name);
  PBXFileReference[ref] = {
    isa: 'PBXFileReference', lastKnownFileType: type, path: `"${name}"`, sourceTree: '"<group>"',
  };
  PBXFileReference[`${ref}_comment`] = basename;
  group.children.push({ value: ref, comment: basename });
  if (!phase) return;
  const buildFile = project.generateUuid();
  const comment = `${basename} in ${phaseName}`;
  PBXBuildFile[buildFile] = { isa: 'PBXBuildFile', fileRef: ref, fileRef_comment: basename };
  PBXBuildFile[`${buildFile}_comment`] = comment;
  phase.files.push({ value: buildFile, comment });
}
