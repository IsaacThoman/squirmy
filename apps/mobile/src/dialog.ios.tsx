import { ActionSheetIOS, Alert, Platform } from 'react-native';
import { confirmationLayout, type AlertButtonSpec, type AlertOptionsSpec } from './dialogButtons';

export type { AlertButtonSpec, AlertOptionsSpec } from './dialogButtons';

/**
 * iOS keeps the system's dialogs. A question about a choice the person just started (which link
 * to make, whether to remove something) is a confirmation dialog, `options.sheet`: it grows from
 * `options.anchor` (a view's React tag) when there is one, and then has no Cancel row, as iOS 26
 * draws an anchored dialog; a tap outside cancels. Anything else is an alert. The Apple TV keeps
 * alerts.
 */
export function showAlert(title: string, message?: string, buttons?: AlertButtonSpec[], options?: AlertOptionsSpec): void {
  if (!options?.sheet || Platform.isTV) {
    Alert.alert(title, message, buttons, options);
    return;
  }
  const all = buttons?.length ? buttons : [{ text: 'OK' }];
  const layout = confirmationLayout(all);
  ActionSheetIOS.showActionSheetWithOptions({
    title, message, options: layout.labels, cancelButtonIndex: layout.cancelIndex,
    destructiveButtonIndex: layout.destructiveIndexes, anchor: options.anchor,
  }, index => all[layout.order[index] ?? -1]?.onPress?.());
}

/** Nothing to host on iOS: the system draws its own alerts. */
export function DialogHost() {
  return null;
}
