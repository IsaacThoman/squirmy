import { describe, expect, it, vi } from 'vitest';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import { playbackDestination, playbackDestinationAccessibility, playbackRoutePicker, showRoutePickerAt, showRoutePickerFrom } from './destination';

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
