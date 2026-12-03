import type { ComponentType } from 'react';
import { Platform } from 'react-native';
import {
  initialWindowMetrics,
  SafeAreaInsetsContext,
  type EdgeInsets,
} from 'react-native-safe-area-context';

export const headlessSafeAreaInsets: EdgeInsets = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

/**
 * When iOS starts React Native without a phone `UIWindow` (CarPlay, Siri, Shortcuts or a widget),
 * `expo-router`'s `SafeAreaProvider` receives no initial metrics and renders `null` until its
 * native view lays out inside a window. Seeding zero insets as the parent context only when no
 * window exists lets `SafeAreaProvider` mount the app immediately; once the phone window connects,
 * `SafeAreaProvider`'s native `onInsetsChange` replaces them with the real window insets.
 */
export function withHeadlessSafeArea(Root: ComponentType): ComponentType {
  if (Platform.OS !== 'ios' || initialWindowMetrics != null) return Root;
  return function HeadlessSafeAreaRoot() {
    return (
      <SafeAreaInsetsContext.Provider value={headlessSafeAreaInsets}>
        <Root />
      </SafeAreaInsetsContext.Provider>
    );
  };
}
