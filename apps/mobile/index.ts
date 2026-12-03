// Matches `expo-router/entry-classic`, wrapping the root so iOS launches without a phone window
// (CarPlay, Siri, Shortcuts, widgets) do not stall behind `SafeAreaProvider`.
import '@expo/metro-runtime';
import { App } from 'expo-router/build/qualified-entry';
import { renderRootComponent } from 'expo-router/build/renderRootComponent';
import { withHeadlessSafeArea } from './src/headlessRoot';

renderRootComponent(withHeadlessSafeArea(App));
