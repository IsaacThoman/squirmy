import { Keyboard, Platform } from 'react-native';
import NowPlayingModule from '../modules/now-playing';

const listeners = new Set<() => void>();

/**
 * Registers a native input that React Native's `Keyboard.dismiss()` does not track (SwiftUI's
 * `SearchFieldView`), so `dismissKeyboard()` clears its focus too.
 */
export function onKeyboardDismiss(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Puts the software keyboard away across React Native `TextInput`s and native iOS SwiftUI/UIKit
 * fields (including iPad's floating keyboard).
 */
export function dismissKeyboard(): void {
  Keyboard.dismiss();
  if (Platform.OS === 'ios') NowPlayingModule?.dismissKeyboard?.();
  for (const listener of listeners) listener();
}
