// Matches `expo-router/entry-classic`, wrapping the root so iOS launches without a phone window
// (CarPlay, Siri, Shortcuts, widgets) do not stall behind `SafeAreaProvider`.
import '@expo/metro-runtime';
import { AppRegistry, Platform } from 'react-native';
import { App } from 'expo-router/build/qualified-entry';
import { renderRootComponent } from 'expo-router/build/renderRootComponent';
import { withHeadlessSafeArea } from './src/headlessRoot';

if (Platform.OS === 'android') {
  const resume = () => require('./src/player/MediaResumeRoot.android') as typeof import('./src/player/MediaResumeRoot.android');
  AppRegistry.registerComponent('SquirmyMediaResume', () => resume().default);
  AppRegistry.registerHeadlessTask('SquirmyMediaResume', () => resume().keepResumeRuntime);
}
renderRootComponent(withHeadlessSafeArea(App));
