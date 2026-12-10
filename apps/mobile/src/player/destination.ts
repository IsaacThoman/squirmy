import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import type { DeviceRow } from './session';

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
