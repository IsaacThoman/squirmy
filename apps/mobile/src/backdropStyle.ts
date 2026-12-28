import { readBackgrounds, type ArtworkBackground, type BackgroundColors } from '@squirmy/client-core';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { accountItem } from './data/accountStorage';

/** Device-local. Older versions stored a blur switch, with one cover hue when off. */
export type BackdropStyle = { artwork: ArtworkBackground; vibrant: boolean; backgrounds?: BackgroundColors };

const item = accountItem<Partial<BackdropStyle> & { blur?: boolean }>('backdropStyle', 'device');
const listeners = new Set<() => void>();
let style: BackdropStyle | null = null;

function current(): BackdropStyle {
  if (!style) {
    const saved = item.read();
    const artwork = saved?.artwork ?? (saved?.blur === false ? 'solid' : 'blurred');
    style = {
      artwork: artwork === 'solid' || artwork === 'off' ? artwork : 'blurred',
      vibrant: saved?.vibrant === true,
      backgrounds: readBackgrounds(saved?.backgrounds),
    };
  }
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

export function backdropStyleNote(artwork: ArtworkBackground): string {
  const pages = 'Now Playing and album, artist, playlist and mix pages';
  if (artwork === 'off') return `${pages} use your app background. Now Playing always uses the dark color.`;
  return artwork === 'blurred'
    ? `${pages} show blurred artwork. Vibrant makes it brighter in Dark Mode.`
    : `${pages} use one color from the artwork.`;
}
