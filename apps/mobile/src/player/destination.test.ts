import { describe, expect, it, vi } from 'vitest';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import { playbackDestination, playbackDestinationAccessibility, playbackRoutePicker } from './destination';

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
