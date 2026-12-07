import { useNavigationContainerRef } from 'expo-router';
import { useEffect, useEffectEvent } from 'react';
import { BackHandler, Platform, StyleSheet } from 'react-native';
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
 * 5. Android itself, once none of the above has anything to do (Home, at its root): the
 *    back-to-home preview. `AppBackPolicy` turns step 4 off there, since React Native's
 *    always-enabled handler would otherwise hide that preview.
 */
export function AppBackPolicy() {
  const navigation = useNavigationContainerRef();
  useEffect(() => {
    const module = SystemBackModule;
    if (Platform.OS !== 'android' || !module) return;
    const update = () => void module.setAppTakesBack(appTakesBack(navigation));
    update();
    const unsubscribe = navigation.addListener('state', update);
    return () => {
      unsubscribe();
      void module.setAppTakesBack(true);
    };
  }, [navigation]);
  return null;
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
