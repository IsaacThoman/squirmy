const fs = require('node:fs');
const path = require('node:path');
const { addCopyPhase, addGroup, addTarget, findTarget, pruneFileReferences, settingsByConfiguration, syncConfigurations, syncGroup, syncPhaseFiles, unquote } = require('../apple-target');
const plist = require('@expo/plist').default;
const { IOSConfig, withInfoPlist, withXcodeProject } = require('expo/config-plugins');

/**
 * Embeds Squirmy for Apple Watch (`apps/watch`) in the iPhone app: the watch app and the
 * extensions it embeds, with the sources and settings `apps/watch/project.json` (the XcodeGen
 * spec, the one list of the watch's targets) gives them. Their files are copied to
 * `ios/SquirmyWatch/` on every prebuild; the watch app goes into the phone app's `Watch/` folder.
 *
 * What differs from the standalone project follows the phone app: bundle ids are the phone's
 * with the watch's suffix (so the development and bench builds have their own), versions are
 * the app's, the team is the app target's, the icon is the app's. An App Group the watch's
 * entitlements name is renamed after the phone's bundle id the same way, and left out with
 * `widgets: false`, like the phone's own (SQUIRMY_IOS_WIDGETS=0).
 *
 * `enabled: false` (SQUIRMY_IOS_WATCH=0) builds the app without the watch app, for a team
 * whose provisioning profiles have no App ID for it yet.
 *
 * Also adds `SquirmyWatchReactHost` to the app target, through which the watch bridge starts
 * React Native without a window when the watch asks while the app is not running.
 */

const folder = 'SquirmyWatch';
const hostSource = 'SquirmyWatchReactHost.swift';
const groupEntitlement = 'com.apple.security.application-groups';
const watchPath = projectRoot => path.join(projectRoot, '..', 'watch');

const productTypes = {
  application: { type: 'com.apple.product-type.application', fileType: 'wrapper.application', extension: 'app' },
  'app-extension': { type: 'com.apple.product-type.app-extension', fileType: 'wrapper.app-extension', extension: 'appex' },
};
const targetKeys = new Set(['type', 'platform', 'sources', 'settings', 'dependencies', 'entitlements']);
const sourceKeys = new Set(['path', 'name']);

module.exports = (config, { enabled = true, widgets = true } = {}) => {
  config = withInfoPlist(config, mod => {
    // Read by the bridge: without the watch app there is nothing to talk to.
    if (enabled) mod.modResults.SquirmyWatchApp = true;
    else delete mod.modResults.SquirmyWatchApp;
    return mod;
  });

  return withXcodeProject(config, mod => {
    const project = mod.modResults;
    const { projectRoot, platformProjectRoot } = mod.modRequest;
    const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
    const app = findTarget(project, projectName);
    if (!app) throw new Error(`Could not find the ${projectName} app target.`);
    addHost(project, projectRoot, app.uuid);

    const spec = readSpec(projectRoot);
    const targets = embeddedTargets(spec);
    const existing = targets.filter(target => project.pbxTargetByName(target.name));
    if (!enabled) {
      if (existing.length) throw new Error(`Run prebuild with --clean to remove the ${targets[0].name} target.`);
      return mod;
    }

    const naming = bundleNaming(spec, mod.ios.bundleIdentifier);
    const files = copySources(targets, projectRoot, path.join(platformProjectRoot, folder), naming);
    const entitlements = writeEntitlements(targets, projectRoot, path.join(platformProjectRoot, folder), naming, widgets);
    const appSettings = settingsByConfiguration(project, app.target.buildConfigurationList);
    const settingsFor = target => configurationsFor(spec, target, { mod, appSettings, naming, entitlements: entitlements.get(target.name) });
    // The copied files may no longer contain entitlements after the widgets flag changes.
    if (existing.length) {
      if (existing.length !== targets.length) throw new Error('Run prebuild with --clean to update the watch targets.');
      const { references, staleRefs } = syncGroup(project, folder, [...files.values()].flat());
      for (const target of targets) {
        const found = findTarget(project, target.name);
        if (!found) throw new Error(`Could not find the ${target.name} target.`);
        syncConfigurations(project, found.target, settingsFor(target), { removeIfMissing: ['CODE_SIGN_ENTITLEMENTS', 'DEVELOPMENT_TEAM'] });
        const sources = target.spec.sources.flatMap(source => files.get(sourcePath(source)));
        syncPhaseFiles(project, references, sources, buildPhasesFor(project, found.target));
      }
      pruneFileReferences(project, staleRefs);
      return mod;
    }
    const group = addGroup(project, folder, [...files.values()].flat());

    // `addTargetDependency` quietly does nothing without these sections.
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const made = new Map();
    for (const target of targets) {
      const sources = target.spec.sources.flatMap(source => files.get(sourcePath(source)));
      made.set(target.name, addTarget(project, target, settingsFor(target), group, sources));
    }
    // The extensions go into the watch app's PlugIns, the watch app into the phone app's Watch folder.
    for (const target of targets) {
      const embedded = (target.spec.dependencies ?? []).filter(dependency => dependency.embed && made.has(dependency.target));
      if (!embedded.length) continue;
      const parent = made.get(target.name);
      project.addTargetDependency(parent.uuid, embedded.map(dependency => made.get(dependency.target).uuid));
      addCopyPhase(project, parent, 'Embed Foundation Extensions', 13, '""', embedded.map(dependency => made.get(dependency.target)));
    }
    const watchApp = made.get(targets[0].name);
    project.addTargetDependency(app.uuid, [watchApp.uuid]);
    addCopyPhase(project, { uuid: app.uuid, target: app.target }, 'Embed Watch Content', 16, '"$(CONTENTS_FOLDER_PATH)/Watch"', [watchApp]);
    return mod;
  });
};

function readSpec(projectRoot) {
  return JSON.parse(fs.readFileSync(path.join(watchPath(projectRoot), 'project.json'), 'utf8'));
}

/** The watch app first, then each watchOS extension; test bundles stay out of the phone app. */
function embeddedTargets(spec) {
  const targets = Object.entries(spec.targets)
    .filter(([, target]) => target.platform === 'watchOS' && productTypes[target.type])
    .map(([name, target]) => ({ name, spec: target, product: productTypes[target.type] }));
  const apps = targets.filter(target => target.spec.type === 'application');
  if (apps.length !== 1) throw new Error('apps/watch/project.json must have exactly one watchOS application target.');
  for (const target of targets) {
    const unknown = Object.keys(target.spec).filter(key => !targetKeys.has(key));
    if (unknown.length) throw new Error(`The watch plugin does not know ${target.name}’s ${unknown.join(', ')} (apps/mobile/modules/watch/app.plugin.js).`);
    for (const source of target.spec.sources) {
      const extra = typeof source === 'object' ? Object.keys(source).filter(key => !sourceKeys.has(key)) : [];
      if (extra.length) throw new Error(`The watch plugin does not know a source’s ${extra.join(', ')} in ${target.name}.`);
    }
    for (const dependency of target.spec.dependencies ?? []) {
      // System frameworks link themselves through Swift's imports.
      if (!dependency.target && !dependency.sdk) throw new Error(`The watch plugin only knows target and sdk dependencies (${target.name}).`);
    }
  }
  return [apps[0], ...targets.filter(target => target !== apps[0])];
}

/** Renames the standalone project's bundle ids (and App Groups) after the phone app's bundle id. */
function bundleNaming(spec, phoneBundleId) {
  const app = Object.values(spec.targets).find(target => target.platform === 'watchOS' && target.type === 'application');
  const base = app.settings.base.INFOPLIST_KEY_WKCompanionAppBundleIdentifier;
  if (!base) throw new Error('The watch app needs INFOPLIST_KEY_WKCompanionAppBundleIdentifier in apps/watch/project.json.');
  const rename = value => {
    if (value === base || value.startsWith(`${base}.`)) return phoneBundleId + value.slice(base.length);
    if (value === `group.${base}` || value.startsWith(`group.${base}.`)) return `group.${phoneBundleId}${value.slice(base.length + 6)}`;
    return value;
  };
  return { base, phoneBundleId, rename };
}

const sourcePath = source => typeof source === 'string' ? source : source.path;

/**
 * Copies every source folder of the embedded targets to `ios/SquirmyWatch/`, at the same
 * relative path, with the phone app's icon in each app icon set and App Groups renamed in
 * property lists. Returns, per source path, the files a target builds from it.
 */
function copySources(targets, projectRoot, destination, naming) {
  fs.rmSync(destination, { recursive: true, force: true });
  const files = new Map();
  for (const source of new Set(targets.flatMap(target => target.spec.sources.map(sourcePath)))) {
    const from = path.join(watchPath(projectRoot), source);
    const to = path.join(destination, source);
    fs.cpSync(from, to, { recursive: true, filter: file => path.basename(file) !== '.DS_Store' });
    files.set(source, listFiles(to, destination));
  }
  for (const set of findFolders(destination, '.appiconset')) {
    const contents = JSON.parse(fs.readFileSync(path.join(set, 'Contents.json'), 'utf8'));
    for (const image of contents.images ?? []) {
      if (image.filename) fs.copyFileSync(path.join(projectRoot, 'assets', 'icon.png'), path.join(set, image.filename));
    }
  }
  for (const [, list] of files) {
    for (const file of list.filter(name => name.endsWith('.plist'))) {
      const full = path.join(destination, file);
      fs.writeFileSync(full, plist.build(renameValues(plist.parse(fs.readFileSync(full, 'utf8')), naming.rename)));
    }
  }
  return files;
}

/** Files under `root`, relative to `base`; an asset catalog counts as one file. */
function listFiles(root, base) {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.endsWith('.xcassets')) walk(full);
      else found.push(path.relative(base, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return found;
}

function findFolders(root, suffix) {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name.endsWith(suffix)) found.push(full);
      else walk(full);
    }
  };
  walk(root);
  return found;
}

function renameValues(value, rename) {
  if (typeof value === 'string') return rename(value);
  if (Array.isArray(value)) return value.map(item => renameValues(item, rename));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renameValues(item, rename)]));
  return value;
}

/**
 * Each target's entitlements, from XcodeGen's `entitlements` (`path` and `properties`) or a
 * CODE_SIGN_ENTITLEMENTS file, written to `ios/SquirmyWatch/`. App Groups are renamed, or left
 * out with the widgets. Returns the file's path in the iOS project per target that has one.
 */
function writeEntitlements(targets, projectRoot, destination, naming, widgets) {
  const written = new Map();
  for (const target of targets) {
    const declared = target.spec.entitlements;
    const file = declared?.path ?? target.spec.settings?.base?.CODE_SIGN_ENTITLEMENTS;
    if (!file) continue;
    const source = path.join(watchPath(projectRoot), file);
    const properties = { ...fs.existsSync(source) ? plist.parse(fs.readFileSync(source, 'utf8')) : {}, ...declared?.properties ?? {} };
    const entitlements = renameValues(properties, naming.rename);
    if (!widgets) delete entitlements[groupEntitlement];
    const targetPath = path.join(destination, file);
    if (!Object.keys(entitlements).length) {
      fs.rmSync(targetPath, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, plist.build(entitlements));
    written.set(target.name, `${folder}/${file}`);
  }
  return written;
}

function buildPhasesFor(project, target) {
  const objects = project.hash.project.objects;
  const phases = {};
  for (const { value } of target.buildPhases ?? []) {
    if (objects.PBXSourcesBuildPhase?.[value]) phases.Sources = objects.PBXSourcesBuildPhase[value];
    else if (objects.PBXResourcesBuildPhase?.[value]) phases.Resources = objects.PBXResourcesBuildPhase[value];
  }
  return phases;
}

/** The project's and the target's settings from the spec, then what follows the phone app, per configuration. */
function configurationsFor(spec, target, { mod, appSettings, naming, entitlements }) {
  const extension = target.spec.type === 'app-extension';
  const configurations = {};
  for (const [name, app] of Object.entries(appSettings)) {
    const debug = /debug/i.test(name);
    const from = { ...spec.settings?.base, ...spec.settings?.configs?.[name], ...target.spec.settings?.base, ...target.spec.settings?.configs?.[name] };
    delete from.CODE_SIGN_ENTITLEMENTS;
    const settings = Object.fromEntries(Object.entries(from).map(([key, value]) => [key, typeof value === 'string' ? naming.rename(value) : value]));
    for (const key of ['INFOPLIST_FILE']) if (settings[key]) settings[key] = `${folder}/${settings[key]}`;
    if (settings.INFOPLIST_KEY_CFBundleDisplayName) {
      settings.INFOPLIST_KEY_CFBundleDisplayName = mod.ios?.infoPlist?.CFBundleDisplayName ?? mod.name;
    }
    const marketingVersion = mod.version || unquote(app.MARKETING_VERSION);
    const buildNumber = mod.ios?.buildNumber ?? (unquote(app.CURRENT_PROJECT_VERSION) || '1');
    configurations[name] = {
      ...settings,
      PRODUCT_NAME: '$(TARGET_NAME)',
      SDKROOT: 'watchos',
      SUPPORTED_PLATFORMS: 'watchos watchsimulator',
      TARGETED_DEVICE_FAMILY: '4',
      WATCHOS_DEPLOYMENT_TARGET: spec.options?.deploymentTarget?.watchOS ?? settings.WATCHOS_DEPLOYMENT_TARGET,
      MARKETING_VERSION: marketingVersion,
      CURRENT_PROJECT_VERSION: buildNumber,
      CODE_SIGN_STYLE: settings.CODE_SIGN_STYLE ?? 'Automatic',
      // Installed inside the phone app, never on its own.
      SKIP_INSTALL: 'YES',
      LD_RUNPATH_SEARCH_PATHS: extension ? '$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks' : '$(inherited) @executable_path/Frameworks',
      SWIFT_ACTIVE_COMPILATION_CONDITIONS: ['$(inherited)', debug && 'DEBUG', settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS].filter(Boolean).join(' '),
      SWIFT_OPTIMIZATION_LEVEL: debug ? '-Onone' : '-O',
      SWIFT_COMPILATION_MODE: debug ? 'singlefile' : 'wholemodule',
      ENABLE_TESTABILITY: debug ? 'YES' : 'NO',
      ...(extension ? { APPLICATION_EXTENSION_API_ONLY: 'YES' } : {}),
      ...(entitlements ? { CODE_SIGN_ENTITLEMENTS: entitlements } : {}),
      ...(app.DEVELOPMENT_TEAM ? { DEVELOPMENT_TEAM: app.DEVELOPMENT_TEAM } : {}),
    };
  }
  return configurations;
}

/** The app target's way for the bridge to start React Native (`app/SquirmyWatchReactHost.swift`). */
function addHost(project, projectRoot, targetUuid) {
  const sourceRoot = IOSConfig.Paths.getSourceRoot(projectRoot);
  const groupName = path.basename(sourceRoot);
  fs.copyFileSync(path.join(__dirname, 'app', hostSource), path.join(sourceRoot, hostSource));
  const filepath = path.posix.join(groupName, hostSource);
  if (!project.hasFile(filepath)) IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath, groupName, project, targetUuid });
}

// For app.plugin.test.ts.
module.exports.embeddedTargets = embeddedTargets;
module.exports.bundleNaming = bundleNaming;
module.exports.readSpec = readSpec;
