import * as Haptics from 'expo-haptics';
import { Alert } from 'react-native';
import { useAccountKey } from '../account/AccountProvider';
import { announce } from '../inlineFeedback';
import type { RowAction } from '../library/BrowseControls';
import { downloadMessage, offersWatch, onWatch, statusFor, watchAction, type WatchTarget } from './model';
import { useWatchSnapshot, watchStore } from './store';

const none = new Map<string, never>();

/**
 * "Download to Apple Watch" or "Remove from Apple Watch" for a page's ⋯ menu, while a watch
 * with Squirmy is paired (and not signed in to another account); nothing otherwise. The watch
 * downloads straight from the server, whenever it gets the request.
 */
export function useWatchActions(target: WatchTarget | null): RowAction[] {
  const accountKey = useAccountKey();
  const { watch, requests } = useWatchSnapshot();
  if (!target || !accountKey || !offersWatch(watch, accountKey)) return [];
  const kept = onWatch(target, statusFor(watch, accountKey), requests.get(accountKey) ?? none);
  return [watchAction(kept, add => add ? send(target, accountKey, true) : Alert.alert(
    `Remove “${target.title}” from your Apple Watch?`, 'It will no longer play on your watch without your iPhone or a connection.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => send(target, accountKey, false) },
    ],
  ))];
}

/** The menu has closed: the phone taps and VoiceOver hears it; a refusal is said in an alert. The app has no toasts. */
function send(target: WatchTarget, accountKey: string, add: boolean) {
  watchStore.request(target, accountKey, downloadMessage(target, accountKey, add)).then(() => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    announce(add ? `Downloading “${target.title}” to your Apple Watch` : `Removing “${target.title}” from your Apple Watch`);
  }, () => Alert.alert(
    add ? `Couldn’t send “${target.title}” to your Apple Watch` : `Couldn’t remove “${target.title}” from your Apple Watch`,
    'Make sure your Apple Watch is paired with this iPhone and Squirmy is installed on it.',
  ));
}
