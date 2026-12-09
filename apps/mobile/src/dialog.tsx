import { useSyncExternalStore } from 'react';
import { type AlertButtonSpec, type AlertOptionsSpec, dialogButtons, sentenceCase } from './dialogButtons';
import { Dialog, ShownPageScheme, type DialogAction } from './material';

export type { AlertButtonSpec, AlertOptionsSpec } from './dialogButtons';

type Pending = { id: number; title: string; message?: string; buttons: AlertButtonSpec[]; options?: AlertOptionsSpec };

// One dialog at a time, the rest waiting their turn, as the system's alerts queue up.
const listeners = new Set<() => void>();
let queue: readonly Pending[] = [];
let nextId = 0;

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const head = () => queue[0] ?? null;

/**
 * `Alert.alert`, drawn as Material 3's dialog on Android: rounded, on `surfaceContainerHigh`,
 * sentence-case text buttons, a destructive button in `error`, and back or a tap outside
 * answering Cancel. Takes the same arguments, so a call site changes only its import; iOS keeps
 * the system alert (dialog.ios.tsx). `DialogHost`, in the root layout, draws it.
 */
export function showAlert(title: string, message?: string, buttons?: AlertButtonSpec[], options?: AlertOptionsSpec): void {
  queue = [...queue, { id: nextId++, title, message, buttons: buttons ?? [], options }];
  emit();
}

/** Closes the dialog on screen, then runs what was chosen: a button that opens another dialog queues it after this one. */
function close(id: number, then?: () => void) {
  if (head()?.id !== id) return;
  queue = queue.slice(1);
  emit();
  then?.();
}

/**
 * Draws the dialogs `showAlert` asks for, one at a time. Mounted once, at the root, so a dialog
 * shows over sheets too. A dialog takes the scheme of what it was opened from, as a sheet does:
 * the cover-coloured page on screen, Now Playing while it is open, or the app's own.
 */
export function DialogHost() {
  const pending = useSyncExternalStore(subscribe, head, head);
  if (!pending) return null;
  const { id, title, message } = pending;
  const layout = dialogButtons(pending.buttons, pending.options);
  const action = (button: AlertButtonSpec): DialogAction => ({
    label: sentenceCase(button.text ?? 'OK'), destructive: button.style === 'destructive', onPress: () => close(id, button.onPress),
  });
  return <ShownPageScheme sheet>
    <Dialog key={id} visible title={title} text={message} confirm={action(layout.confirm)}
      dismiss={layout.dismiss && action(layout.dismiss)} actions={layout.middle.map(action)}
      dismissible={layout.dismissible} onDismiss={() => close(id, layout.onDismiss)} />
  </ShownPageScheme>;
}
