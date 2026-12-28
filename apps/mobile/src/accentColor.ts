import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { accentColors, type AccentColor } from './accentShades';
import { accountItem } from './data/accountStorage';

/**
 * The accent colour on the iPhone and iPad: tabs, switches, links, prominent buttons and liked
 * hearts (`docs/ios-design.md`, the accent rule). Purple until changed. Kept on this device only.
 * The app icon, Liked Songs' cover and the widgets stay purple.
 */
const item = accountItem<AccentColor>('accentColor', 'device');
const listeners = new Set<() => void>();
let accent: AccentColor | null = null;

function current(): AccentColor {
  if (!accent) {
    const stored = item.read();
    accent = stored && accentColors.includes(stored) ? stored : 'purple';
  }
  return accent;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether the app follows the setting, and Settings has it: Android takes the wallpaper's colours, and the TV its own. */
export function accentColorAvailable(): boolean {
  return Platform.OS === 'ios' && !Platform.isTV;
}

export const useAccentColor: () => AccentColor = accentColorAvailable()
  ? function usePhoneAccentColor() {
      return useSyncExternalStore(subscribe, current);
    }
  : function useDefaultAccentColor() {
      return 'purple';
    };

export function setAccentColor(next: AccentColor): void {
  accent = next;
  item.write(next);
  for (const listener of listeners) listener();
}

/** Settings' section and its choices. */
export const accentColorTitle = 'Accent Color';
export const accentColorLabels: Record<AccentColor, string> = {
  purple: 'Purple', pink: 'Pink', rose: 'Rose', orange: 'Orange', green: 'Green', blue: 'Blue',
};
