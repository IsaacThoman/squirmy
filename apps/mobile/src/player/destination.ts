import type { AccessibilityActionEvent } from 'react-native';
import type NowPlaying from '../../modules/now-playing';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import type { DeviceRow } from './session';

type RoutePicker = Pick<NonNullable<typeof NowPlaying>, 'showRoutePicker'>;

/** The system picker controls only this device's audio, including while it plays separately. */
export function playbackRoutePicker({ remote }: { remote: boolean }, nativePicker: RoutePicker | null): RoutePicker | null {
  return remote ? null : nativePicker;
}

const playbackDevicesAction = [{ name: 'devices', label: 'Playback Devices' }];

/** VoiceOver activation follows the tap. The system picker leaves the sheet as a separate action. */
export function playbackDestinationAccessibility(opensRoutePicker: boolean, onPress: () => void, onDevices?: () => void) {
  const alternate = opensRoutePicker ? onDevices : undefined;
  return {
    accessibilityHint: opensRoutePicker ? 'Chooses AirPlay or Bluetooth' : 'Opens Playback Device',
    onAccessibilityTap: onPress,
    accessibilityActions: alternate ? playbackDevicesAction : undefined,
    onAccessibilityAction: alternate ? ({ nativeEvent }: Pick<AccessibilityActionEvent, 'nativeEvent'>) => {
      if (nativeEvent.actionName === 'devices') alternate();
    } : undefined,
  };
}

export type Destination = {
  /**
   * The SF Symbol, as Now Playing's route button draws it: the detached mark, the other device
   * that plays, this phone's own output (AirPods, a car, a HomePod), or AirPlay's symbol while
   * the phone plays on its own speaker.
   */
  icon: string;
  /** Where the music is heard, for VoiceOver. */
  label: string;
  /** Another device plays, or this one plays apart: the symbol takes the accent. */
  away: boolean;
};

/** The mini-player's playback destination. `route`: where this phone's own sound goes (`useAudioRoute`), null on its speaker. */
export function playbackDestination(
  { output, remote, detached }: { output: Pick<DeviceRow, 'icon' | 'name'>; remote: boolean; detached: boolean },
  route: { icon: string; name: string } | null,
): Destination {
  if (detached) return { icon: DETACHED_SYMBOL, label: DETACHED_LABEL, away: true };
  if (remote) return { icon: output.icon, label: `Playing on ${output.name}`, away: true };
  if (route) return { icon: route.icon, label: `Playing on ${route.name}`, away: false };
  return { icon: 'airplay.audio', label: `Playing on ${output.name}`, away: false };
}
