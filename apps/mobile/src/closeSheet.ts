import { StackActions, useNavigation, useRoute } from 'expo-router/react-navigation';
import { useRouter } from 'expo-router';
import { useCallback } from 'react';

/** Closes the sheet on screen, or goes home when it was opened by a link with nothing beneath. */
export function closeSheet(router: ReturnType<typeof useRouter>) {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/**
 * Closes the sheet this is called from, whatever is on top of it by then. A sheet closes once
 * it has animated away, and a tap made meanwhile (the ⋮ of the next song) may already have
 * opened another sheet over it: `closeSheet`'s Back then closed that new sheet instead, and
 * the tap seemed to do nothing. A sheet already gone is left alone.
 */
export function useCloseOwnSheet() {
  const router = useRouter();
  const navigation = useNavigation();
  const { key } = useRoute();
  return useCallback(() => {
    const state = navigation.getState();
    const index = state?.routes.findIndex(route => route.key === key) ?? -1;
    if (!state || index < 0) return;
    if (index === 0) router.replace('/');
    // A pop from this route, not from the top (React Navigation's stack router reads `source`).
    else navigation.dispatch({ ...StackActions.pop(), source: key, target: state.key });
  }, [key, navigation, router]);
}
