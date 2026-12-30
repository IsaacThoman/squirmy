const fs = require('node:fs');
const path = require('node:path');
const {
  IOSConfig,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require('expo/config-plugins');
const { findTarget } = require('../apple-target');

const sourceName = 'SquirmyCarPlayScenes.swift';
const carRole = 'CPTemplateApplicationSceneSessionRoleApplication';
const phoneRole = 'UIWindowSceneSessionRoleApplication';
const phoneDelegate = 'SquirmyCarPlayPhoneSceneDelegate';
const expoPhoneDelegate = '$(PRODUCT_MODULE_NAME).SceneDelegate';
const carEntitlement = 'com.apple.developer.carplay-audio';

module.exports = (config, { enabled = false } = {}) => {
  config = withEntitlementsPlist(config, (mod) => {
    const entitlements = mod.modResults;
    if (enabled) {
      entitlements[carEntitlement] = true;
    } else {
      delete entitlements[carEntitlement];
    }
    return mod;
  });

  config = withInfoPlist(config, (mod) => {
    const plist = mod.modResults;
    const manifest = plist.UIApplicationSceneManifest ?? {};
    const scenes = manifest.UISceneConfigurations ?? {};

    if (enabled) {
      if (!scenes[phoneRole] && !mod.modRequest.introspect) {
        throw new Error('Squirmy CarPlay requires Expo’s generated phone scene.');
      }
      manifest.UIApplicationSupportsMultipleScenes = true;
      manifest.UISceneConfigurations = scenes;
      plist.UIApplicationSceneManifest = manifest;
      for (const phone of scenes[phoneRole] ?? []) {
        if (phone.UISceneDelegateClassName === expoPhoneDelegate) phone.UISceneDelegateClassName = phoneDelegate;
      }
      scenes[carRole] = [{
        UISceneConfigurationName: 'CarPlay',
        UISceneClassName: 'CPTemplateApplicationScene',
        UISceneDelegateClassName: 'SquirmyCarPlaySceneDelegate',
      }];
    } else if (scenes[carRole]) {
      // A developer can re-run prebuild with a different entitlement setting; Siri keys are owned by app-intents.
      delete scenes[carRole];
      for (const phone of scenes[phoneRole] ?? []) {
        if (phone.UISceneDelegateClassName === phoneDelegate) phone.UISceneDelegateClassName = expoPhoneDelegate;
      }
      manifest.UIApplicationSupportsMultipleScenes = false;
    }
    return mod;
  });

  return withXcodeProject(config, (mod) => {
    const sourceRoot = IOSConfig.Paths.getSourceRoot(mod.modRequest.projectRoot);
    const sourcePath = path.join(sourceRoot, sourceName);
    const groupName = path.basename(sourceRoot);
    // The embedded Watch app is also a com.apple.product-type.application.
    const app = findTarget(mod.modResults, groupName);
    if (!app) throw new Error(`Could not find the ${groupName} app target.`);
    const filepath = path.posix.join(groupName, sourceName);
    if (!enabled) {
      if (mod.modResults.hasFile(filepath)) {
        const group = mod.modResults.findPBXGroupKey({ name: groupName });
        mod.modResults.removeSourceFile(filepath, { target: app.uuid }, group);
        fs.rmSync(sourcePath, { force: true });
      }
      return mod;
    }
    fs.copyFileSync(path.join(__dirname, 'plugin', sourceName), sourcePath);
    if (mod.modResults.hasFile(filepath)) return mod;
    mod.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
      filepath,
      groupName,
      project: mod.modResults,
      targetUuid: app.uuid,
    });
    return mod;
  });
};
