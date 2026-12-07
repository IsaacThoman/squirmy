import { Alert } from 'react-native';
import type { AlertButtonSpec, AlertOptionsSpec } from './dialogButtons';

export type { AlertButtonSpec, AlertOptionsSpec } from './dialogButtons';

/** iOS keeps the system alert, as it always has. */
export function showAlert(title: string, message?: string, buttons?: AlertButtonSpec[], options?: AlertOptionsSpec): void {
  Alert.alert(title, message, buttons, options);
}

/** Nothing to host on iOS: the system draws its own alerts. */
export function DialogHost() {
  return null;
}
