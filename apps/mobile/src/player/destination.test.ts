import { describe, expect, it, vi } from 'vitest';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import {
  buildOutputButtonBehavior, outputButtonAccessibility, playbackDestination, playbackDestinationAccessibility, playbackRoutePicker,
  resolveOutputButtonAction, showRoutePickerAt, showRoutePickerFrom,
} from './destination';
import type { OutputButtonAction } from './outputButtonActions';

const phone = { icon: 'iphone', name: 'This iPhone' };
const airpods = { icon: 'airpods.pro', name: 'Isa’s AirPods Pro' };

describe('playbackRoutePicker', () => {
  const picker = { showRoutePicker: async () => {} };

  it.each([
    { remote: false, detached: false },
    { remote: false, detached: true },
  ])('uses the system picker for local playback (detached: $detached)', output => {
    expect(playbackRoutePicker(output, picker)).toBe(picker);
  });

  it('falls back to Playback Device while another device plays', () => {
    expect(playbackRoutePicker({ remote: true }, picker)).toBeNull();
  });

  it('falls back to Playback Device without the native picker', () => {
    expect(playbackRoutePicker({ remote: false }, null)).toBeNull();
  });
});

describe('showRoutePickerAt', () => {
  const button = { x: 120, y: 1380, width: 64, height: 56 };

  it('points the picker at the button that opened it', () => {
    const picker = { showRoutePicker: vi.fn(async () => {}) };
    showRoutePickerAt(picker, button);
    expect(picker.showRoutePicker).toHaveBeenCalledWith(button);
  });

  it.each([null, undefined, { ...button, width: 0 }, { ...button, height: 0 }])('opens it without an anchor when there is none to point at (%o)', anchor => {
    const picker = { showRoutePicker: vi.fn(async () => {}) };
    showRoutePickerAt(picker, anchor);
    expect(picker.showRoutePicker).toHaveBeenCalledWith();
  });
});

describe('showRoutePickerFrom', () => {
  it('measures the view as the tap lands and points the picker at it', () => {
    const picker = { showRoutePicker: vi.fn(async () => {}) };
    const view = { measureInWindow: vi.fn((callback: (x: number, y: number, width: number, height: number) => void) => callback(76, 1352, 100, 56)) };
    showRoutePickerFrom(picker, view);
    expect(view.measureInWindow).toHaveBeenCalledOnce();
    expect(picker.showRoutePicker).toHaveBeenCalledWith({ x: 76, y: 1352, width: 100, height: 56 });
  });

  it('opens the picker without an anchor when the view is gone', () => {
    const picker = { showRoutePicker: vi.fn(async () => {}) };
    showRoutePickerFrom(picker, null);
    expect(picker.showRoutePicker).toHaveBeenCalledWith();
  });

  it('opens the picker without an anchor when the view is not laid out', () => {
    const picker = { showRoutePicker: vi.fn(async () => {}) };
    showRoutePickerFrom(picker, { measureInWindow: callback => callback(0, 0, 0, 0) });
    expect(picker.showRoutePicker).toHaveBeenCalledWith();
  });
});

describe('resolveOutputButtonAction', () => {
  it('keeps configured actions when the system route picker is available', () => {
    expect(resolveOutputButtonAction('devices', true)).toBe('devices');
    expect(resolveOutputButtonAction('airplay', true)).toBe('airplay');
    expect(resolveOutputButtonAction('none', true)).toBe('none');
  });

  it('falls back from airplay to devices when the system route picker is unavailable, while keeping none disabled', () => {
    expect(resolveOutputButtonAction('devices', false)).toBe('devices');
    expect(resolveOutputButtonAction('airplay', false)).toBe('devices');
    expect(resolveOutputButtonAction('none', false)).toBe('none');
  });
});

describe('buildOutputButtonBehavior', () => {
  const allActions: readonly OutputButtonAction[] = ['devices', 'airplay', 'none'];
  const allCombinations = allActions.flatMap(tap => allActions.map(longPress => ({ tap, longPress })));

  it.each(allCombinations)('wires tap=$tap and longPress=$longPress cleanly for local playback', ({ tap, longPress }) => {
    const picker = { showRoutePicker: vi.fn(async () => {}) };
    const anchor = { measureInWindow: vi.fn((cb: (x: number, y: number, w: number, h: number) => void) => cb(10, 20, 80, 56)) };
    const onDevices = vi.fn();
    const onTapFeedback = vi.fn();
    const onLongPressFeedback = vi.fn();

    const behavior = buildOutputButtonBehavior({ tap, longPress }, {
      routePicker: picker,
      anchor: () => anchor,
      onDevices,
      onTapFeedback,
      onLongPressFeedback,
    });

    expect(behavior.tapAction).toBe(tap);
    expect(behavior.longPressAction).toBe(longPress);

    if (tap === 'none') {
      expect(behavior.onPress).toBeUndefined();
    } else {
      behavior.onPress!();
      expect(onTapFeedback).toHaveBeenCalledOnce();
      if (tap === 'airplay') {
        expect(picker.showRoutePicker).toHaveBeenCalledWith({ x: 10, y: 20, width: 80, height: 56 });
        expect(onDevices).not.toHaveBeenCalled();
      } else {
        expect(onDevices).toHaveBeenCalledOnce();
        expect(picker.showRoutePicker).not.toHaveBeenCalled();
      }
    }

    picker.showRoutePicker.mockClear();
    onDevices.mockClear();

    if (longPress === 'none') {
      expect(behavior.onLongPress).toBeUndefined();
    } else {
      behavior.onLongPress!();
      expect(onLongPressFeedback).toHaveBeenCalledOnce();
      if (longPress === 'airplay') {
        expect(picker.showRoutePicker).toHaveBeenCalledWith({ x: 10, y: 20, width: 80, height: 56 });
        expect(onDevices).not.toHaveBeenCalled();
      } else {
        expect(onDevices).toHaveBeenCalledOnce();
        expect(picker.showRoutePicker).not.toHaveBeenCalled();
      }
    }
  });

  it.each(allCombinations)('falls back airplay to devices and preserves disabled gestures when remote (tap=$tap, longPress=$longPress)', ({ tap, longPress }) => {
    const onDevices = vi.fn();
    const behavior = buildOutputButtonBehavior({ tap, longPress }, {
      routePicker: null,
      anchor: () => null,
      onDevices,
    });

    expect(behavior.tapAction).toBe(tap === 'none' ? 'none' : 'devices');
    expect(behavior.longPressAction).toBe(longPress === 'none' ? 'none' : 'devices');

    if (tap === 'none') expect(behavior.onPress).toBeUndefined();
    else {
      behavior.onPress!();
      expect(onDevices).toHaveBeenCalledTimes(1);
    }

    if (longPress === 'none') expect(behavior.onLongPress).toBeUndefined();
    else {
      behavior.onLongPress!();
      expect(onDevices).toHaveBeenCalledTimes(tap === 'none' ? 1 : 2);
    }
  });
});

describe('outputButtonAccessibility', () => {
  it('exposes Playback Device on tap and AirPlay as custom action for the default combination', () => {
    const onTap = vi.fn();
    const onLongPress = vi.fn();
    const props = outputButtonAccessibility('devices', 'airplay', { onTap, onLongPress });

    expect(props.accessibilityRole).toBe('button');
    expect(props.accessibilityHint).toBe('Opens Playback Device');
    expect(props.accessibilityActions).toEqual([{ name: 'airplay', label: 'AirPlay and Bluetooth' }]);
    props.onAccessibilityTap?.();
    expect(onTap).toHaveBeenCalledOnce();
    props.onAccessibilityAction?.({ nativeEvent: { actionName: 'airplay' } });
    expect(onLongPress).toHaveBeenCalledOnce();
  });

  it('exposes AirPlay on tap and Playback Devices as custom action when swapped', () => {
    const onTap = vi.fn();
    const onLongPress = vi.fn();
    const props = outputButtonAccessibility('airplay', 'devices', { onTap, onLongPress });

    expect(props.accessibilityRole).toBe('button');
    expect(props.accessibilityHint).toBe('Chooses AirPlay or Bluetooth');
    expect(props.accessibilityActions).toEqual([{ name: 'devices', label: 'Playback Devices' }]);
    props.onAccessibilityTap?.();
    expect(onTap).toHaveBeenCalledOnce();
    props.onAccessibilityAction?.({ nativeEvent: { actionName: 'devices' } });
    expect(onLongPress).toHaveBeenCalledOnce();
  });

  it('omits duplicate custom actions when both gestures run the same action or long press is disabled', () => {
    const onTap = vi.fn();
    const onLongPress = vi.fn();

    for (const [tap, longPress, hint] of [
      ['devices', 'devices', 'Opens Playback Device'],
      ['airplay', 'airplay', 'Chooses AirPlay or Bluetooth'],
      ['devices', 'none', 'Opens Playback Device'],
      ['airplay', 'none', 'Chooses AirPlay or Bluetooth'],
    ] as const) {
      const props = outputButtonAccessibility(tap, longPress, {
        onTap,
        onLongPress: longPress === 'none' ? undefined : onLongPress,
      });
      expect(props.accessibilityRole).toBe('button');
      expect(props.accessibilityHint).toBe(hint);
      expect(props.accessibilityActions).toBeUndefined();
      expect(props.onAccessibilityAction).toBeUndefined();
      expect(props.onAccessibilityTap).toBe(onTap);
    }
  });

  it('describes touch-and-hold and provides a VoiceOver action when only long press is enabled', () => {
    const onAirPlay = vi.fn();
    const airplayOnly = outputButtonAccessibility('none', 'airplay', { onLongPress: onAirPlay });
    expect(airplayOnly.accessibilityRole).toBe('button');
    expect(airplayOnly.accessibilityHint).toBe('Touch and hold to choose AirPlay or Bluetooth');
    expect(airplayOnly.onAccessibilityTap).toBeUndefined();
    expect(airplayOnly.accessibilityActions).toEqual([{ name: 'airplay', label: 'AirPlay and Bluetooth' }]);
    airplayOnly.onAccessibilityAction?.({ nativeEvent: { actionName: 'airplay' } });
    expect(onAirPlay).toHaveBeenCalledOnce();

    const onDevices = vi.fn();
    const devicesOnly = outputButtonAccessibility('none', 'devices', { onLongPress: onDevices });
    expect(devicesOnly.accessibilityRole).toBe('button');
    expect(devicesOnly.accessibilityHint).toBe('Touch and hold to open Playback Device');
    expect(devicesOnly.onAccessibilityTap).toBeUndefined();
    expect(devicesOnly.accessibilityActions).toEqual([{ name: 'devices', label: 'Playback Devices' }]);
    devicesOnly.onAccessibilityAction?.({ nativeEvent: { actionName: 'devices' } });
    expect(onDevices).toHaveBeenCalledOnce();
  });

  it('presents the output label as plain text with no interactive actions when both gestures are disabled', () => {
    const props = outputButtonAccessibility('none', 'none', {});
    expect(props.accessibilityRole).toBe('text');
    expect(props.accessibilityHint).toBeUndefined();
    expect(props.onAccessibilityTap).toBeUndefined();
    expect(props.accessibilityActions).toBeUndefined();
    expect(props.onAccessibilityAction).toBeUndefined();
  });
});

describe('playbackDestinationAccessibility', () => {
  it('activates the picker and offers Playback Devices as a separate action', () => {
    const openPicker = vi.fn();
    const openDevices = vi.fn();
    const props = playbackDestinationAccessibility(true, openPicker, openDevices);

    expect(props.accessibilityHint).toBe('Chooses AirPlay or Bluetooth');
    expect(props.accessibilityActions).toEqual([{ name: 'devices', label: 'Playback Devices' }]);
    props.onAccessibilityTap();
    expect(openPicker).toHaveBeenCalledOnce();
    expect(openDevices).not.toHaveBeenCalled();
    props.onAccessibilityAction?.({ nativeEvent: { actionName: 'devices' } });
    expect(openDevices).toHaveBeenCalledOnce();
  });

  it('activates Playback Device directly when the picker is unavailable', () => {
    const openDevices = vi.fn();
    const props = playbackDestinationAccessibility(false, openDevices, openDevices);

    expect(props.accessibilityHint).toBe('Opens Playback Device');
    expect(props.accessibilityActions).toBeUndefined();
    expect(props.onAccessibilityAction).toBeUndefined();
    props.onAccessibilityTap();
    expect(openDevices).toHaveBeenCalledOnce();
  });
});

describe('playbackDestination', () => {
  it('shows AirPlay’s symbol while this phone plays on its own speaker', () => {
    expect(playbackDestination({ output: phone, remote: false, detached: false }, null))
      .toEqual({ icon: 'airplay.audio', label: 'Playing on This iPhone', away: false });
  });

  it('shows the output this phone plays through, and names it', () => {
    expect(playbackDestination({ output: { ...phone, icon: 'airpods.pro' }, remote: false, detached: false }, airpods))
      .toEqual({ icon: 'airpods.pro', label: 'Playing on Isa’s AirPods Pro', away: false });
  });

  it('shows another device playing, over this phone’s own route', () => {
    expect(playbackDestination({ output: { icon: 'laptopcomputer', name: 'MacBook Air' }, remote: true, detached: false }, airpods))
      .toEqual({ icon: 'laptopcomputer', label: 'Playing on MacBook Air', away: true });
  });

  it('marks this phone playing apart', () => {
    expect(playbackDestination({ output: phone, remote: false, detached: true }, airpods))
      .toEqual({ icon: DETACHED_SYMBOL, label: DETACHED_LABEL, away: true });
  });
});
