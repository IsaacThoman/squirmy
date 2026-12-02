import type { ClientDevice } from '@squirmy/contracts';
import { Platform } from 'react-native';

/**
 * What this device is, decided once here so every screen agrees: an iPad is never called an
 * iPhone. The copy says "this iPhone", "this iPad", "this Apple TV" or, on Android, "this phone".
 */
export type DeviceNoun = 'iPhone' | 'iPad' | 'phone' | 'Apple TV';

/** The parts of `Platform` that tell devices apart. tvOS reports its OS as `ios` too. */
type PlatformInfo = { OS: string; isPad?: boolean; isTV?: boolean };

export function deviceNounOf({ OS, isPad = false, isTV = false }: PlatformInfo): DeviceNoun {
  if (isTV) return 'Apple TV';
  if (OS === 'ios') return isPad ? 'iPad' : 'iPhone';
  return 'phone';
}

/** The kind the server is told, so other devices' pickers show an iPad as one. */
export function deviceKindOf({ OS, isPad = false, isTV = false }: PlatformInfo): ClientDevice['kind'] {
  if (isTV) return 'tv';
  if (OS === 'ios') return isPad ? 'ipad' : 'ios';
  return OS === 'android' ? 'android' : 'other';
}

/** This device's noun, for copy: "Nothing on this iPad matches". */
export function deviceNoun(): DeviceNoun {
  return deviceNounOf(Platform);
}

/** This device's kind, as `ClientDevice` sends it. */
export function deviceKind(): ClientDevice['kind'] {
  return deviceKindOf(Platform);
}
