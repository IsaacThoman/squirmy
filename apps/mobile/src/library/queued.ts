import * as Haptics from 'expo-haptics';
import { announce } from '../inlineFeedback';
import { playbackStatus } from '../player/usePlaybackStatus';
import { queuedMessage } from './albumActions';
import { queuedNotice } from './trackActionList';

/**
 * Says that songs went into the queue: a menu closes on them and the queue is out of sight, so
 * the phone taps once and VoiceOver hears it. The app has no toasts.
 */
export function confirmQueued(placement: 'next' | 'last') {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  announce(queuedMessage(placement));
}

/**
 * Says that `title` (a song, an album, a playlist or any list) went into the queue, the same on
 * the phone and the TV: the player's status line says so, the phone taps, and VoiceOver hears it.
 */
export function reportQueued(title: string, placement: 'next' | 'last') {
  playbackStatus.report(queuedNotice(title, placement));
  confirmQueued(placement);
}
