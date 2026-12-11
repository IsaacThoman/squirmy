import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import AppIntents from '../../modules/app-intents';
import { accountItem } from '../data/accountStorage';

/**
 * Whether Squirmy feeds SiriKit's media suggestions (`INUpcomingMediaManager`, `INMediaUserContext`
 * and `INPlayMediaIntent` donations) so iOS can surface Squirmy albums, playlists and mixes in
 * Lock Screen and Control Center "Not Playing" suggestions. Off by default; kept on this device
 * only, because it is about the phone in hand.
 */
const item = accountItem<boolean>('mediaSuggestions', 'device');
const listeners = new Set<() => void>();
let enabled: boolean | null = null;

function current(): boolean {
  enabled ??= item.read() ?? false;
  return enabled;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useMediaSuggestions(): boolean {
  return useSyncExternalStore(subscribe, current);
}

export function setMediaSuggestions(next: boolean): void {
  enabled = next;
  item.write(next);
  for (const listener of listeners) listener();
}

/** Reset the in-memory cache so tests can start from stored state. */
export function resetMediaSuggestionsForTest(): void {
  enabled = null;
}

/** Settings' row and its footer. */
export const mediaSuggestionsLabel = 'Media Suggestions';
export const mediaSuggestionsNote = 'Shares what you play and Jump back in with iOS so Squirmy can appear in Lock Screen and Control Center suggestions.';

/** Whether Settings has the row: iOS phone/iPad builds compiled with the SiriKit media entitlement. */
export function mediaSuggestionsAvailable(): boolean {
  return Platform.OS === 'ios' && !Platform.isTV && Boolean(AppIntents?.hasMediaSuggestions);
}
