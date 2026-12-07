import { AndroidHaptics, performAndroidHapticsAsync } from 'expo-haptics';
import { Platform } from 'react-native';

/**
 * Android's own haptic constants (`View.performHapticFeedback`, so the user's touch feedback
 * setting holds), never `Vibrator` buzzes. expo-haptics throws for a constant newer than the
 * system rather than falling back, so each kind names its fallback as AndroidX's
 * `HapticFeedbackConstantsCompat` does.
 */
const api = Platform.OS === 'android' ? Number(Platform.Version) : 0;

function perform(type: AndroidHaptics, since: number, fallback: AndroidHaptics | null) {
  if (Platform.OS !== 'android') return;
  const chosen = api >= since ? type : fallback;
  if (chosen) performAndroidHapticsAsync(chosen).catch(() => undefined);
}

export const haptics = {
  /** A switch or toggle button turned on. */
  toggleOn: () => perform(AndroidHaptics.Toggle_On, 34, AndroidHaptics.Context_Click),
  /** A switch or toggle button turned off. */
  toggleOff: () => perform(AndroidHaptics.Toggle_Off, 34, AndroidHaptics.Clock_Tick),
  /** A choice in a segmented button, button group or chip set; a slider's step. */
  segmentTick: () => perform(AndroidHaptics.Segment_Tick, 34, AndroidHaptics.Context_Click),
  /** Ticks while scrubbing continuously. */
  frequentTick: () => perform(AndroidHaptics.Segment_Frequent_Tick, 34, AndroidHaptics.Clock_Tick),
  /** Something done that the user waited on (a swipe action committed, an item added). */
  confirm: () => perform(AndroidHaptics.Confirm, 30, AndroidHaptics.Virtual_Key),
  /** Something refused (a failed action, an invalid drop). */
  reject: () => perform(AndroidHaptics.Reject, 30, AndroidHaptics.Long_Press),
  /** A long press that opened a menu. */
  longPress: () => perform(AndroidHaptics.Long_Press, 0, null),
  /** A drag to reorder picked an item up. */
  dragStart: () => perform(AndroidHaptics.Drag_Start, 34, AndroidHaptics.Long_Press),
  /** A swipe or drag began and ended. */
  gestureStart: () => perform(AndroidHaptics.Gesture_Start, 30, AndroidHaptics.Virtual_Key),
  gestureEnd: () => perform(AndroidHaptics.Gesture_End, 30, AndroidHaptics.Context_Click),
} as const;
