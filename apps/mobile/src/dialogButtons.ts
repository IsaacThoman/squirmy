/** A button of `showAlert`, as `Alert.alert` takes them. */
export type AlertButtonSpec = { text?: string; style?: 'default' | 'cancel' | 'destructive'; onPress?: () => void };
/** `cancelable`: back and a tap outside close it even without a Cancel button. `onDismiss` runs when they do. */
export type AlertOptionsSpec = { cancelable?: boolean; onDismiss?: () => void };

// The words the shared labels capitalise in Apple's title case that are plain words, not names:
// "Liked Songs", a playlist's or a sign-in provider's name keep theirs.
const plainWords = new Set([
  'Account', 'Activity', 'Add', 'Again', 'Album', 'All', 'Another', 'Anyway', 'Boost', 'Browser', 'Cache', 'Code', 'Content',
  'Device', 'Download', 'Downloads', 'Edge', 'Equalizer', 'History', 'In', 'Limit', 'Listening', 'Loudness', 'Night', 'Out', 'Passkey',
  'Playlist', 'Quality', 'Reducer', 'Rules', 'Saver', 'Second', 'Seconds', 'Song', 'Speaker', 'Transitions', 'Up', 'Upload', 'Uploads',
]);

/**
 * Material's labels are sentence case, where the shared ones follow Apple's title case:
 * "Remove Download" reads "Remove download", "Per Song" "Per song", "Sign In with Authentik"
 * "Sign in with Authentik". Only the known plain words change, and never the first word of a
 * sentence or a word inside quotation marks (a playlist's name), so names stay as written.
 * Works on a whole note as well as a label: "Late Night fills out the bass" → "Late night…".
 */
export function sentenceCase(label: string): string {
  let quoted = false;
  let sentenceStart = true;
  return label.split(' ').map(word => {
    const opens = /^[“"‘(]/.test(word);
    const bare = word.replace(/^[“"‘(]+/, '').replace(/[”"’).,:;!?…]+$/, '');
    const keep = sentenceStart || quoted || opens || !plainWords.has(bare);
    if (opens && !/[”"’]\W*$/.test(word)) quoted = true;
    else if (quoted && /[”"’]\W*$/.test(word)) quoted = false;
    sentenceStart = /[.!?:]$/.test(word);
    return keep ? word : word.replace(bare, bare.toLowerCase());
  }).join(' ');
}

/**
 * Where `Alert.alert`'s buttons go in a Material dialog. The Cancel-style button is the dismiss
 * button; the last other one is the confirm button at the end, the action the dialog is about;
 * the rest sit between. Back and a tap outside answer Cancel, close a lone OK, or, with
 * `cancelable`, run `onDismiss`; otherwise the dialog has to be answered.
 */
export function dialogButtons(buttons: readonly AlertButtonSpec[], options?: AlertOptionsSpec) {
  const all = buttons.length ? buttons : [{ text: 'OK' }];
  const cancel = all.find(button => button.style === 'cancel');
  const others = all.filter(button => button !== cancel);
  const confirm = others.at(-1) ?? cancel!;
  return {
    confirm,
    dismiss: cancel && cancel !== confirm ? cancel : undefined,
    middle: others.slice(0, -1),
    dismissible: Boolean(cancel) || all.length === 1 || options?.cancelable === true,
    onDismiss: cancel?.onPress ?? (all.length === 1 ? all[0].onPress : options?.onDismiss),
  };
}
