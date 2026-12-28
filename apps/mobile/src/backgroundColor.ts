import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import {
  backgroundPresetLabels, isCustomBackgroundHex, normalizeBackgroundChoice,
  type BackgroundChoice, type BackgroundPresetId,
} from './backgroundShades';
import { accountItem } from './data/accountStorage';

/**
 * Custom app background colour on iOS (iPhone and iPad) and Android, and whether it replaces
 * artwork backdrop blurs on collection pages and Now Playing. Kept on this device only.
 */
export type BackgroundColorSetting = {
  color: BackgroundChoice;
  overrideBackdrop: boolean;
};

const defaults: BackgroundColorSetting = { color: 'default', overrideBackdrop: false };
const item = accountItem<Partial<BackgroundColorSetting>>('backgroundColor', 'device');
const listeners = new Set<() => void>();
let setting: BackgroundColorSetting | null = null;

function current(): BackgroundColorSetting {
  if (!setting) {
    const stored = item.read();
    setting = {
      color: normalizeBackgroundChoice(stored?.color),
      overrideBackdrop: stored?.overrideBackdrop === true,
    };
  }
  return setting;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether the app follows the setting and Settings offers it: iPhone, iPad and Android (the TV keeps its own). */
export function backgroundColorAvailable(): boolean {
  return !Platform.isTV && (Platform.OS === 'ios' || Platform.OS === 'android');
}

export const useBackgroundColor: () => BackgroundColorSetting = backgroundColorAvailable()
  ? function useDeviceBackgroundColor() {
      return useSyncExternalStore(subscribe, current);
    }
  : function useDefaultBackgroundColor() {
      return defaults;
    };

/** Convenience hook for pages and Now Playing: true when the app background replaces artwork blurs. */
export function useOverridesBackdrop(): boolean {
  return useBackgroundColor().overrideBackdrop;
}

export function setBackgroundColor(change: Partial<BackgroundColorSetting>): void {
  const prev = current();
  setting = {
    color: change.color !== undefined ? normalizeBackgroundChoice(change.color) : prev.color,
    overrideBackdrop: change.overrideBackdrop !== undefined ? change.overrideBackdrop : prev.overrideBackdrop,
  };
  item.write(setting);
  for (const listener of listeners) listener();
}

/** Presets offered on this platform. iOS's Default is already Pure Black / White, so it omits the duplicate. */
export function backgroundPresetsForPlatform(): readonly BackgroundPresetId[] {
  return Platform.OS === 'ios'
    ? ['default', 'slate', 'midnight', 'plum', 'forest', 'warm']
    : ['default', 'black', 'slate', 'midnight', 'plum', 'forest', 'warm'];
}

export const backgroundColorTitle = 'Background Color';
export const overrideBackdropLabel = 'Override Background Blurs';
export const customColorLabel = 'Custom Color';

/** Short summary shown on Android's Settings hub row. */
export function backgroundColorSummary(value: BackgroundColorSetting): string {
  const name = isCustomBackgroundHex(value.color) ? value.color : backgroundPresetLabels[value.color];
  return value.overrideBackdrop ? `${name} · Solid pages` : name;
}

export function backgroundColorNote(overrideBackdrop: boolean): string {
  return overrideBackdrop
    ? 'Your background colour replaces artwork backdrops on Now Playing and album, artist, playlist and mix pages.'
    : 'Sets the app background colour across Home, Library and Search. Turn on Override Background Blurs to use it on album, artist, playlist, mix and Now Playing pages too.';
}
