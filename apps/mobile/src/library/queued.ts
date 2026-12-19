import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';
import { playbackStatus } from '../player/usePlaybackStatus';
import { queuedNotice } from './trackActionList';

/**
 * Only after the player accepted the songs. Its status line already announces the message and
 * title together, so a second announcement here would cut the first one short.
 */
export function reportQueued(title: string, placement: 'next' | 'last') {
  playbackStatus.report(queuedNotice(title, placement));
  if (!Platform.isTV) void Promise.resolve(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)).catch(() => undefined);
}
