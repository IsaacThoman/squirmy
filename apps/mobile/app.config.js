const { createRunOncePlugin, withMod, withPodfile, withPodfileProperties, withXcodeProject } = require('expo/config-plugins');

const devClientPackages = [
  'expo-dev-client',
  'expo-dev-launcher',
  'expo-dev-menu',
  'expo-dev-menu-interface',
  'expo-manifests',
  'expo-updates-interface',
];

// @expo/prebuild-config auto-applies expo-dev-client/launcher/menu whenever expo-dev-client is
// installed in package.json (ignoring autolinking excludes). No-op run-once plugins prevent that
// in non-development builds so release builds never gain exp+ schemes, _expo._tcp, or dev phases.
const skipDevClientPlugins = ['expo-dev-client', 'expo-dev-launcher', 'expo-dev-menu'].map(
  name => createRunOncePlugin(config => config, name, '0.0.0'),
);

const withExcludedExpoModules = excluded => config => withPodfile(config, mod => {
  const pattern = /^([ \t]*)use_expo_modules!(?:\([^)]*\))?[ \t]*$/m;
  if (!pattern.test(mod.modResults.contents)) {
    throw new Error('Could not find use_expo_modules! in Podfile.');
  }
  const call = excluded.length
    ? `use_expo_modules!(exclude: [${excluded.map(name => `'${name}'`).join(', ')}])`
    : 'use_expo_modules!';
  mod.modResults.contents = mod.modResults.contents.replace(pattern, `$1${call}`);
  return mod;
});

const iosDeploymentTarget = '26.0';
// The TV app's system context menus and menu buttons need tvOS 17, which every Apple TV that ran 16 can run.
const tvosDeploymentTarget = '17.0';
const withIosProjectDeploymentTarget = config => withXcodeProject(config, mod => {
  const project = mod.modResults;
  const root = project.hash.project.objects.PBXProject?.[project.hash.project.rootObject];
  const configs = project.hash.project.objects.XCConfigurationList?.[root?.buildConfigurationList]?.buildConfigurations ?? [];
  for (const { value } of configs) {
    const buildSettings = project.hash.project.objects.XCBuildConfiguration?.[value]?.buildSettings;
    if (buildSettings?.IPHONEOS_DEPLOYMENT_TARGET) {
      buildSettings.IPHONEOS_DEPLOYMENT_TARGET = iosDeploymentTarget;
    }
  }
  return mod;
});
const withTvPods = config => withPodfileProperties(config, mod => {
  mod.modResults['ios.deploymentTarget'] = tvosDeploymentTarget;
  return mod;
});

// expo-splash-screen's image-less path drops the image view from SplashScreen.storyboard but leaves
// behind its template constraints (whose IDs do not match the hashed IDs it looks up), the index-0
// image resource, and the bare template's systemBackgroundColor instead of SplashScreenBackground.
// Registered before expo-splash-screen so it runs after its storyboard mod.
const withCleanPlainIosSplash = config => withMod(config, {
  platform: 'ios',
  mod: 'splashScreenStoryboard',
  action: mod => {
    const view = mod.modResults.document?.scenes?.[0]?.scene?.[0]?.objects?.[0]?.viewController?.[0]?.view?.[0];
    if (view?.constraints?.[0]?.constraint) {
      view.constraints[0].constraint = view.constraints[0].constraint.filter(
        c => c.$?.firstItem !== 'EXPO-SplashScreen' && c.$?.secondItem !== 'EXPO-SplashScreen',
      );
      if (view.constraints[0].constraint.length === 0) delete view.constraints;
    }
    if (view?.subviews?.[0]?.imageView?.length === 0) {
      delete view.subviews[0].imageView;
      if (Object.keys(view.subviews[0]).length === 0) delete view.subviews;
    }
    if (view) {
      view.color = [{ $: { key: 'backgroundColor', name: 'SplashScreenBackground' } }];
    }
    const resources = mod.modResults.document?.resources?.[0];
    if (resources?.image) {
      resources.image = resources.image.filter(
        img => img.$?.name !== 'SplashScreenLogo' && img.$?.name !== 'SplashScreenLegacy',
      );
      if (resources.image.length === 0) delete resources.image;
    }
    if (resources) {
      resources.namedColor ??= [];
      if (!resources.namedColor.some(color => color.$?.name === 'SplashScreenBackground')) {
        resources.namedColor.push({
          $: { name: 'SplashScreenBackground' },
          color: [{
            $: {
              alpha: '1.000',
              red: '1.00000000000000',
              green: '1.00000000000000',
              blue: '1.00000000000000',
              customColorSpace: 'sRGB',
              colorSpace: 'custom',
            },
          }],
        });
      }
    }
    return mod;
  },
});

module.exports = ({ config }) => {
  const variant = process.env.SQUIRMY_APP_VARIANT;
  const development = variant === 'development';
  const bench = variant === 'bench' || process.env.EXPO_PUBLIC_SQUIRMY_BENCH === '1';
  // Xcode's bundling phase does not pass EXPO_TV on, but names the platform it builds for.
  const tv = process.env.EXPO_TV === '1' || /^appletv/.test(process.env.PLATFORM_NAME ?? '');
  const excludedModules = [
    ...(bench ? [] : ['bench']),
    ...(development ? [] : devClientPackages),
  ];
  // The native audio engine's Info.plist keys, for the phone and the TV alike.
  // Keep expo-dev-client out of non-development builds and SquirmyBench out of non-bench builds.
  const plugins = [
    ...config.plugins,
    ...(development ? [['expo-dev-client', { addGeneratedScheme: false }]] : skipDevClientPlugins),
    withExcludedExpoModules(excludedModules),
    './modules/audio-engine/app.plugin.js',
  ];

  if (tv) {
    return {
      ...config,
      orientation: 'landscape',
      userInterfaceStyle: 'dark',
      version: process.env.SQUIRMY_IOS_VERSION ?? config.version,
      ios: {
        ...config.ios,
        icon: config.icon,
        buildNumber: process.env.SQUIRMY_IOS_BUILD_NUMBER ?? config.ios.buildNumber,
        infoPlist: {
          ...config.ios.infoPlist,
          UIBackgroundModes: ['audio'],
          NSLocalNetworkUsageDescription: 'Squirmy finds your music server on your local network.',
          NSBonjourServices: ['_squirmy._tcp'],
        },
      },
      plugins: [
        ...plugins.filter(plugin => plugin !== 'expo-router' && plugin[0] !== 'expo-splash-screen'),
        ['expo-router', { root: './tv-app' }],
        ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 190, backgroundColor: '#12101C' }],
        ['@react-native-tvos/config-tv', { isTV: true, tvosDeploymentTarget, appleTVImages: require('./assets/tv/brand-assets.cjs') }],
        withTvPods,
      ],
    };
  }

  const ios = { ...config.ios, deploymentTarget: iosDeploymentTarget };

  // Siri, Shortcuts and Spotlight, the widgets and the Live Activity, on the phone only.
  // SQUIRMY_IOS_WIDGETS=0 leaves out the widget extension and its App Group; SQUIRMY_IOS_SIRI=0
  // leaves out the SiriKit media entitlement when CarPlay is also off.
  const widgets = process.env.SQUIRMY_IOS_WIDGETS !== '0';
  const carplay = process.env.SQUIRMY_IOS_CARPLAY === '1';
  const siri = process.env.SQUIRMY_IOS_SIRI !== '0' || carplay;
  plugins.unshift(withCleanPlainIosSplash);
  plugins.push(withIosProjectDeploymentTarget);
  plugins.push(['./modules/app-intents/app.plugin.js', { widgets, siri }]);
  plugins.push(['./modules/carplay/app.plugin.js', { enabled: carplay }]);
  // Squirmy for Apple Watch (apps/watch), embedded in the phone app. SQUIRMY_IOS_WATCH=0 leaves it
  // out; its App Group, if it has one, goes with the widgets'.
  plugins.push(['./modules/watch/app.plugin.js', { enabled: process.env.SQUIRMY_IOS_WATCH !== '0', widgets }]);
  // Only a build associated with an operator's HTTPS domains can open its Listen Together links.
  plugins.push(['./modules/app-clip/app.plugin.js', { domains: process.env.SQUIRMY_IOS_APP_CLIP_DOMAINS }]);

  // A Release build with bench mode (src/dev/bench), installed beside the real app.
  if (variant === 'bench') {
    return {
      ...config,
      scheme: 'squirmy-bench',
      ios: {
        ...ios,
        bundleIdentifier: 'com.isaacthoman.squirmy.bench',
        infoPlist: { ...ios.infoPlist, CFBundleDisplayName: 'Squirmy Bench' },
      },
      android: { ...config.android, package: 'com.isaacthoman.squirmy.bench' },
      plugins,
    };
  }

  if (!development) {
    return {
      ...config,
      version: process.env.SQUIRMY_IOS_VERSION ?? config.version,
      ios: {
        ...ios,
        buildNumber: process.env.SQUIRMY_IOS_BUILD_NUMBER ?? ios.buildNumber,
      },
      plugins,
    };
  }

  return {
    ...config,
    name: 'Squirmy Dev',
    scheme: 'squirmy-dev',
    ios: {
      ...ios,
      bundleIdentifier: 'com.isaacthoman.music.dev',
      infoPlist: {
        ...ios.infoPlist,
        NSLocalNetworkUsageDescription: 'Squirmy Dev connects to your music server, and to Metro on your Mac to load the latest app code.',
      },
    },
    android: { ...config.android, package: 'com.isaacthoman.music.dev' },
    plugins,
  };
};
