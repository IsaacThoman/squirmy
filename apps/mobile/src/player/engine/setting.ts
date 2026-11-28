import { useState } from 'react';
import { Platform } from 'react-native';
import NativeAudio from '../../../modules/audio-engine';
import { accountItem } from '../../data/accountStorage';

/** `classic` is `ExpoAudioEngine`; `native` is the engine in `modules/audio-engine`. */
export type PlaybackEngineKind = 'classic' | 'native';

/** Kept on this device only: the engine belongs to the build and the device, not the account. */
const engineItem = accountItem<PlaybackEngineKind>('playbackEngine', 'device');

/** Android uses Media3. Apple builds with the native module default to Native. */
export function storedEngine(): PlaybackEngineKind {
  if (Platform.OS === 'android') return 'native';
  if (Platform.OS !== 'ios' || NativeAudio === null) return 'classic';
  return engineItem.read() === 'classic' ? 'classic' : 'native';
}

export const engineOptions: readonly { value: PlaybackEngineKind; label: string }[] = [
  { value: 'classic', label: 'Classic' },
  { value: 'native', label: 'Native' },
];

export const engineNote = 'Native plays one song into the next without a gap and is the default. You can switch to Classic during this TestFlight cycle. A change applies the next time Squirmy opens.';

/** Development and TestFlight builds that have the native engine offer the choice. */
export function showsEngineSetting(): boolean {
  return Platform.OS !== 'android' && NativeAudio !== null && (__DEV__ || NativeAudio.isTestFlight === true);
}

/** Settings' engine choice: what is stored, which takes effect at the next launch. */
export function useEngineSetting(): [PlaybackEngineKind, (kind: PlaybackEngineKind) => void] {
  const [kind, setKind] = useState(storedEngine);
  return [kind, next => {
    engineItem.write(next);
    setKind(next);
  }];
}
