import { useNavigationContainerRef } from 'expo-router';
import { useEffect, useEffectEvent, useState } from 'react';
import { BackHandler, Keyboard, Platform, StyleSheet, TextInput } from 'react-native';
import { PredictiveBack, SystemBackModule } from '../modules/now-playing';
import { appTakesBack } from './backPolicy';

/**
 * Who takes Android's back, in the order Android asks:
 *
 * 1. Windows of their own (Compose sheets, menus and dialogs, React Native `Modal`s) take it
 *    while they are open, with their own predictive animation.
 * 2. `SystemBack` (below) and Now Playing, while they say so: something open inside a screen.
 * 3. The stack whose pushed page is in front (react-native-screens, patched in
 *    `patches/react-native-screens+…`): the page follows the finger and pops natively.
 * 4. React Navigation, through React Native's back handling: closes a sheet presented by the
 *    root stack, and from Library or Search goes to Home (the tabs' `firstRoute` history).
 * 5. `AppBackPolicy`, once none of the above has anything to do (Home, at its root): the app goes
 *    to the background, as Home does. Android would close the activity instead, and React
 *    Native's surface and the player with it, stopping the music.
 */
export function AppBackPolicy() {
  const navigation = useNavigationContainerRef();
  useEffect(() => {
    const module = SystemBackModule;
    if (Platform.OS !== 'android' || !module) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (appTakesBack(navigation)) return false;
      void module.moveTaskToBack();
      return true;
    });
    return () => subscription.remove();
  }, [navigation]);
  return null;
}

/**
 * While the soft keyboard is up, back hides it (and leaves the field it was typing into) before
 * anything else, as everywhere on Android. The keyboard's own back handler loses to one that
 * turns on after it (a search view opening as its field takes focus, a page's stack), and then
 * back closed the search view, losing the query, or the page under an orphaned keyboard.
 * Mounted once, at the app's root.
 */
export function KeyboardBack() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setShown(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setShown(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return <SystemBack enabled={shown} onBack={() => {
    TextInput.State.currentlyFocusedInput()?.blur();
    Keyboard.dismiss();
  }} />;
}

/**
 * Takes Android's back ahead of the screen's stack while `enabled`, for something open inside
 * a screen (a search view, a selection): back closes it first rather than leaving the page.
 * Draws nothing. Elsewhere, and without the native view, it listens through `BackHandler`.
 */
export function SystemBack({ enabled, onBack }: { enabled: boolean; onBack: () => void }) {
  const back = useEffectEvent(onBack);
  useEffect(() => {
    if (PredictiveBack || !enabled) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => subscription.remove();
  }, [enabled]);
  if (!PredictiveBack) return null;
  return <PredictiveBack enabled={enabled} style={styles.zero} onBackInvoke={onBack} />;
}

const styles = StyleSheet.create({
  zero: { position: 'absolute', width: 0, height: 0 },
});
