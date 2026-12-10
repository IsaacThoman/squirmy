import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { accountItem } from './data/accountStorage';

/**
 * How an iOS page over a cover (Now Playing, an album's, an artist's, a playlist's, a mix's) is coloured.
 * `blur`: the cover's own colours, blurred past recognition (client-core's backdrop); off, one
 * hue from the cover (`pageBackdrop`). `vibrant`: the blurred colours as bright as Dark's band
 * allows rather than dimmed; it only applies with `blur`. Kept on this device only.
 */
export type BackdropStyle = { blur: boolean; vibrant: boolean };

const defaults: BackdropStyle = { blur: true, vibrant: false };
const item = accountItem<Partial<BackdropStyle>>('backdropStyle', 'device');
const listeners = new Set<() => void>();
let style: BackdropStyle | null = null;

function current(): BackdropStyle {
  style ??= { ...defaults, ...item.read() };
  return style;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useBackdropStyle(): BackdropStyle {
  return useSyncExternalStore(subscribe, current);
}

export function setBackdropStyle(change: Partial<BackdropStyle>): void {
  style = { ...current(), ...change };
  item.write(style);
  for (const listener of listeners) listener();
}

/** Whether pages follow the setting, and Settings has its rows: iPhone and iPad (Android and the TV keep the blurred backdrop). */
export function backdropStyleAvailable(): boolean {
  return Platform.OS === 'ios' && !Platform.isTV;
}

/** Settings' rows and their footer. */
export const backdropBlurLabel = 'Background Blur';
export const backdropVibrantLabel = 'Vibrant';
/** The footer under them, for whether pages are blurred. */
export function backdropStyleNote(blur: boolean): string {
  return blur
    ? 'Now Playing and album, artist, playlist and mix pages show their artwork’s colours, blurred; Vibrant shows them brighter.'
    : 'Now Playing and album, artist, playlist and mix pages take one colour from their artwork.';
}
