import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { accountItem } from '../data/accountStorage';
import type { DeviceNoun } from '../thisDevice';

/** What tapping or touching and holding Now Playing's bottom-center output button does on iOS. */
export type OutputButtonAction = 'devices' | 'airplay' | 'none';

export type OutputButtonActions = {
  tap: OutputButtonAction;
  longPress: OutputButtonAction;
};

/** Default gesture actions on iOS Now Playing: tap opens Squirmy's playback menu, long press opens AirPlay. */
export const defaultOutputButtonActions: OutputButtonActions = {
  tap: 'devices',
  longPress: 'airplay',
};

const validActions = new Set<string>(['devices', 'airplay', 'none']);

function isOutputButtonAction(value: unknown): value is OutputButtonAction {
  return typeof value === 'string' && validActions.has(value);
}

/** Normalizes stored or partial settings, falling back to the defaults for missing or invalid values. */
export function normalizeOutputButtonActions(raw: unknown): OutputButtonActions {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  return {
    tap: isOutputButtonAction(record?.tap) ? record.tap : defaultOutputButtonActions.tap,
    longPress: isOutputButtonAction(record?.longPress) ? record.longPress : defaultOutputButtonActions.longPress,
  };
}

const item = accountItem<Partial<OutputButtonActions>>('outputButtonActions', 'device');
const listeners = new Set<() => void>();
let actions: OutputButtonActions | null = null;

function current(): OutputButtonActions {
  actions ??= normalizeOutputButtonActions(item.read());
  return actions;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Tap and long-press actions for iOS Now Playing's bottom-center output button. Kept on this device only. */
export function useOutputButtonActions(): OutputButtonActions {
  return useSyncExternalStore(subscribe, current);
}

export function setOutputButtonActions(change: Partial<OutputButtonActions>): void {
  actions = normalizeOutputButtonActions({ ...current(), ...change });
  item.write(actions);
  for (const listener of listeners) listener();
}

/** Only iPhone and iPad have Now Playing's AirPlay/output button (Android has no AirPlay; Apple TV has its own picker). */
export function outputButtonActionsAvailable(): boolean {
  return Platform.OS === 'ios' && !Platform.isTV;
}

export const outputButtonActionOptions: readonly { value: OutputButtonAction; label: string }[] = [
  { value: 'devices', label: 'Squirmy Playback Menu' },
  { value: 'airplay', label: 'AirPlay Menu' },
  { value: 'none', label: 'Do Nothing' },
];

export const outputButtonSectionTitle = 'Now Playing Output Button';
export const outputButtonTapLabel = 'Tap';
export const outputButtonLongPressLabel = 'Long Press';

export function outputButtonNote(device: DeviceNoun): string {
  return `Chooses what happens when you tap or touch and hold the output button between Lyrics and Queue on Now Playing. AirPlay Menu applies while this ${device} plays; while another device plays, it opens the Squirmy playback menu.`;
}
