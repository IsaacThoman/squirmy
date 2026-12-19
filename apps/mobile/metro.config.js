// Expo's defaults. Bench builds (EXPO_PUBLIC_SQUIRMY_BENCH=1, see src/dev/bench) add their
// React commit hook ahead of everything else and keep function names, so render counts name
// their components. SQUIRMY_BENCH_PROFILING=1 also swaps in React's profiling renderer, which
// times each commit. Other builds get the defaults unchanged.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Defer module evaluation until first use so cold launch does not eagerly execute secondary
// screens, external backends, or unused contract schemas before the first frame.
const baseGetTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
  const base = baseGetTransformOptions ? await baseGetTransformOptions(...args) : {};
  return {
    ...base,
    transform: {
      ...base?.transform,
      experimentalImportSupport: true,
      inlineRequires: true,
    },
  };
};

if (process.env.EXPO_PUBLIC_SQUIRMY_BENCH === '1') {
  const getPolyfills = config.serializer.getPolyfills;
  config.serializer.getPolyfills = options => [...getPolyfills(options), path.join(__dirname, 'src/dev/bench/reactHook.js')];
  config.transformer.minifierConfig = { ...config.transformer.minifierConfig, keep_fnames: true, keep_classnames: true };
  if (process.env.SQUIRMY_BENCH_PROFILING === '1') {
    const resolveRequest = config.resolver.resolveRequest;
    config.resolver.resolveRequest = (context, moduleName, platform) => {
      const name = moduleName.endsWith('/implementations/ReactFabric-prod') ? moduleName.replace(/-prod$/, '-profiling') : moduleName;
      return (resolveRequest ?? context.resolveRequest)(context, name, platform);
    };
  }
}

module.exports = config;
