import type { ClientDevice } from '@squirmy/contracts';
import { Dimensions, Platform } from 'react-native';

/**
 * What this device is, decided once here so every screen agrees: an iPad is never called an
 * iPhone. The copy says "this iPhone", "this iPad", "this Apple TV" or, on Android, "this phone"
 * or "this tablet".
 */
export type DeviceNoun = 'iPhone' | 'iPad' | 'phone' | 'tablet' | 'Apple TV';

/**
 * What tells devices apart: parts of `Platform` (tvOS reports its OS as `ios` too), and the
 * screen's shorter side in dp, as Android's `Platform` does not say which devices are tablets.
 */
type PlatformInfo = { OS: string; isPad?: boolean; isTV?: boolean; shortestSide?: number };

/** Android's own line between phones and tablets (`sw600dp`). */
const tabletShortestSide = 600;

export function deviceNounOf({ OS, isPad = false, isTV = false, shortestSide = 0 }: PlatformInfo): DeviceNoun {
  if (isTV) return 'Apple TV';
  if (OS === 'ios') return isPad ? 'iPad' : 'iPhone';
  return shortestSide >= tabletShortestSide ? 'tablet' : 'phone';
}

/** The kind the server is told, so other devices' pickers show an iPad as one. */
export function deviceKindOf({ OS, isPad = false, isTV = false }: PlatformInfo): ClientDevice['kind'] {
  if (isTV) return 'tv';
  if (OS === 'ios') return isPad ? 'ipad' : 'ios';
  return OS === 'android' ? 'android' : 'other';
}

/** This device's noun, for copy: "Nothing on this iPad matches". */
export function deviceNoun(): DeviceNoun {
  if (Platform.OS !== 'android') return deviceNounOf(Platform);
  const { width, height } = Dimensions.get('screen');
  return deviceNounOf({ OS: Platform.OS, isTV: Platform.isTV, shortestSide: Math.min(width, height) });
}

/** This device's kind, as `ClientDevice` sends it. */
export function deviceKind(): ClientDevice['kind'] {
  return deviceKindOf(Platform);
}
