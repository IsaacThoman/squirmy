import type { AccessibilityActionEvent } from 'react-native';
import type NowPlaying from '../../modules/now-playing';
import type { WindowRect } from '../../modules/now-playing';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import type { OutputButtonAction, OutputButtonActions } from './outputButtonActions';
import type { DeviceRow } from './session';

type RoutePicker = Pick<NonNullable<typeof NowPlaying>, 'showRoutePicker'>;

/** The system picker controls only this device's audio, including while it plays separately. */
export function playbackRoutePicker({ remote }: { remote: boolean }, nativePicker: RoutePicker | null): RoutePicker | null {
  return remote ? null : nativePicker;
}

/** Resolves a configured output-button action against whether the system route picker is available. */
export function resolveOutputButtonAction(action: OutputButtonAction, hasRoutePicker: boolean): OutputButtonAction {
  if (action === 'airplay') return hasRoutePicker ? 'airplay' : 'devices';
  return action;
}

/** A view that can say where it is on screen, such as a React Native view's ref. */
type Measurable = { measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void };

/**
 * Opens the system picker with its popover (iPad) pointing at `anchor`, the button that opened
 * it. Without an anchor, or one not laid out yet, the picker points where it does by default.
 */
export function showRoutePickerAt(picker: RoutePicker, anchor: WindowRect | null | undefined): void {
  void (anchor && anchor.width > 0 && anchor.height > 0 ? picker.showRoutePicker(anchor) : picker.showRoutePicker());
}

/** As `showRoutePickerAt`, pointing at `view`, measured as the tap lands: Now Playing may have moved since it was laid out. */
export function showRoutePickerFrom(picker: RoutePicker, view: Measurable | null | undefined): void {
  if (!view) return showRoutePickerAt(picker, null);
  view.measureInWindow((x, y, width, height) => showRoutePickerAt(picker, { x, y, width, height }));
}

/**
 * Builds tap and long-press callbacks and effective actions for Now Playing's output button
 * from the user's configured gesture actions and whether the system route picker is available.
 */
export function buildOutputButtonBehavior(
  configured: OutputButtonActions,
  options: {
    routePicker: RoutePicker | null;
    anchor: () => Measurable | null | undefined;
    onDevices: () => void;
    onTapFeedback?: () => void;
    onLongPressFeedback?: () => void;
  },
) {
  const tapAction = resolveOutputButtonAction(configured.tap, options.routePicker !== null);
  const longPressAction = resolveOutputButtonAction(configured.longPress, options.routePicker !== null);
  const makeHandler = (action: OutputButtonAction, feedback?: () => void): (() => void) | undefined => {
    if (action === 'none') return undefined;
    return () => {
      feedback?.();
      if (action === 'airplay' && options.routePicker) showRoutePickerFrom(options.routePicker, options.anchor());
      else options.onDevices();
    };
  };
  return {
    tapAction,
    longPressAction,
    onPress: makeHandler(tapAction, options.onTapFeedback),
    onLongPress: makeHandler(longPressAction, options.onLongPressFeedback),
  };
}

const playbackDevicesAction = [{ name: 'devices', label: 'Playback Devices' }];
const airPlayAction = [{ name: 'airplay', label: 'AirPlay and Bluetooth' }];

/** VoiceOver role, hint, tap activation and custom actions for Now Playing's configurable output button. */
export function outputButtonAccessibility(
  tap: OutputButtonAction,
  longPress: OutputButtonAction,
  handlers: { onTap?: () => void; onLongPress?: () => void },
) {
  if (tap === 'none' && longPress === 'none') {
    return {
      accessibilityRole: 'text' as const,
      accessibilityHint: undefined,
      onAccessibilityTap: undefined,
      accessibilityActions: undefined,
      onAccessibilityAction: undefined,
    };
  }
  if (tap !== 'none') {
    const secondary = longPress !== 'none' && longPress !== tap && handlers.onLongPress ? longPress : null;
    const accessibilityActions = secondary === 'airplay' ? airPlayAction : secondary === 'devices' ? playbackDevicesAction : undefined;
    return {
      accessibilityRole: 'button' as const,
      accessibilityHint: tap === 'airplay' ? 'Chooses AirPlay or Bluetooth' : 'Opens Playback Device',
      onAccessibilityTap: handlers.onTap,
      accessibilityActions,
      onAccessibilityAction: secondary ? ({ nativeEvent }: Pick<AccessibilityActionEvent, 'nativeEvent'>) => {
        if (nativeEvent.actionName === secondary) handlers.onLongPress?.();
      } : undefined,
    };
  }
  const accessibilityActions = handlers.onLongPress
    ? (longPress === 'airplay' ? airPlayAction : playbackDevicesAction)
    : undefined;
  return {
    accessibilityRole: 'button' as const,
    accessibilityHint: longPress === 'airplay'
      ? 'Touch and hold to choose AirPlay or Bluetooth'
      : 'Touch and hold to open Playback Device',
    onAccessibilityTap: undefined,
    accessibilityActions,
    onAccessibilityAction: accessibilityActions ? ({ nativeEvent }: Pick<AccessibilityActionEvent, 'nativeEvent'>) => {
      if (nativeEvent.actionName === longPress) handlers.onLongPress?.();
    } : undefined,
  };
}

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
