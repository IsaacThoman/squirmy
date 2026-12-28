/** A button of `showAlert`, as `Alert.alert` takes them. */
export type AlertButtonSpec = { text?: string; style?: 'default' | 'cancel' | 'destructive'; onPress?: () => void };
/**
 * `cancelable`: back and a tap outside close it even without a Cancel button. `onDismiss` runs when they do.
 * `sheet` (iOS): a confirmation dialog rather than an alert, growing from `anchor` (a view's React tag) when given.
 */
export type AlertOptionsSpec = { cancelable?: boolean; onDismiss?: () => void; sheet?: boolean; anchor?: number };

// The words the shared labels capitalise in Apple's title case that are plain words, not names:
// "Liked Songs", a playlist's or a sign-in provider's name keep theirs.
const plainWords = new Set([
  'Account', 'Activity', 'Add', 'Again', 'Album', 'All', 'Another', 'Anyway', 'Apps', 'Attention', 'Background', 'Black', 'Blurs', 'Boost', 'Browser', 'Cache', 'Code', 'Color', 'Content',
  'Device', 'Download', 'Downloads', 'Edge', 'Equalizer', 'Format', 'History', 'In', 'Limit', 'Listening', 'Loudness', 'Night', 'Normalization', 'Only', 'Out', 'Override', 'Passkey',
  'Playlist', 'Quality', 'Reducer', 'Repeat', 'Rules', 'Saver', 'Second', 'Seconds', 'Sharing', 'Song', 'Speaker', 'Streaming', 'Transitions', 'Up', 'Upload', 'Uploads',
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

// Short words Apple's title case leaves lower case inside a label ("Add to Playlist").
const minorWords = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);

/**
 * Apple's title case for a label written in sentence case, for iOS where the shared label is
 * Material's: "Add to playlist" → "Add to Playlist", "Play separately on this iPhone" →
 * "Play Separately on This iPhone". Only labels the app writes go through it, never a name.
 */
export function titleCase(label: string): string {
  return label.split(' ').map((word, index, words) => {
    const lower = word.toLowerCase();
    if (index > 0 && index < words.length - 1 && minorWords.has(lower)) return lower;
    // A name with its own capitals (iPhone, iPad) keeps them.
    if (/[A-Z]/.test(word.slice(1))) return word;
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(' ');
}

/**
 * The buttons of a confirmation dialog in the system's order: the actions as given, Cancel last
 * (the system leaves it out when the dialog is anchored; dismissing it then runs Cancel too).
 */
export function confirmationLayout(buttons: readonly AlertButtonSpec[]) {
  const cancel = buttons.findIndex(button => button.style === 'cancel');
  const order = [...buttons.keys()].filter(index => index !== cancel);
  if (cancel >= 0) order.push(cancel);
  return {
    order,
    labels: order.map(index => buttons[index]!.text ?? 'OK'),
    cancelIndex: cancel >= 0 ? order.length - 1 : undefined,
    destructiveIndexes: order.flatMap((index, at) => buttons[index]!.style === 'destructive' ? [at] : []),
  };
}
