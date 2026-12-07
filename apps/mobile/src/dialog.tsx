import { useSyncExternalStore } from 'react';
import { Dialog, type DialogAction } from './material';

/** A button of `showAlert`, as `Alert.alert` takes them. */
export type AlertButtonSpec = { text?: string; style?: 'default' | 'cancel' | 'destructive'; onPress?: () => void };
/** `cancelable`: back and a tap outside close it even without a Cancel button. `onDismiss` runs when they do. */
export type AlertOptionsSpec = { cancelable?: boolean; onDismiss?: () => void };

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
  queue = [...queue, { id: nextId++, title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }], options }];
  emit();
}

/** Closes the dialog on screen, then runs what was chosen: a button that opens another dialog queues it after this one. */
function close(id: number, then?: () => void) {
  if (head()?.id !== id) return;
  queue = queue.slice(1);
  emit();
  then?.();
}

/** Draws the dialogs `showAlert` asks for, one at a time. Mounted once, at the root, so a dialog shows over sheets too. */
export function DialogHost() {
  const pending = useSyncExternalStore(subscribe, head, head);
  if (!pending) return null;
  const { id, title, message, buttons, options } = pending;
  const action = (button: AlertButtonSpec): DialogAction => ({
    label: button.text ?? 'OK', destructive: button.style === 'destructive', onPress: () => close(id, button.onPress),
  });
  const cancel = buttons.find(button => button.style === 'cancel');
  const others = buttons.filter(button => button !== cancel);
  // The last button is the one Android puts at the end: the action the dialog is about.
  const confirm = others.at(-1) ?? cancel!;
  const middle = others.slice(0, -1);
  // Back answers Cancel; a lone button (an OK) is answered by closing too.
  const dismissible = Boolean(cancel) || buttons.length === 1 || options?.cancelable === true;
  const dismiss = () => close(id, cancel?.onPress ?? (buttons.length === 1 ? buttons[0].onPress : options?.onDismiss));
  return <Dialog key={id} visible title={title} text={message} confirm={action(confirm)}
    dismiss={cancel && cancel !== confirm ? action(cancel) : undefined} actions={middle.map(action)}
    dismissible={dismissible} onDismiss={dismiss} />;
}
