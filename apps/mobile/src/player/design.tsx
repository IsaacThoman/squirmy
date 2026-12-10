import * as Haptics from 'expo-haptics';

export function selectionFeedback() {
  void Haptics.selectionAsync().catch(() => {});
}

/** A long press that opens something, as a context menu's. */
export function holdFeedback() {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
}
