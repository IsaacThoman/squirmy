import { ClientDevice } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { deviceKind, deviceKindOf, deviceNoun, deviceNounOf } from './thisDevice';

const platform = vi.hoisted(() => ({ OS: 'ios', isPad: true, isTV: false }));
const screen = vi.hoisted(() => ({ width: 1280, height: 800 }));
vi.mock('react-native', () => ({ Platform: platform, Dimensions: { get: () => screen } }));

describe('this device', () => {
  it('tells an iPad from an iPhone, and the Apple TV from both', () => {
    expect(deviceNounOf({ OS: 'ios', isPad: false, isTV: false })).toBe('iPhone');
    expect(deviceNounOf({ OS: 'ios', isPad: true, isTV: false })).toBe('iPad');
    // tvOS reports its OS as `ios` too.
    expect(deviceNounOf({ OS: 'ios', isPad: false, isTV: true })).toBe('Apple TV');
    expect(deviceNounOf({ OS: 'android', isTV: false })).toBe('phone');
  });

  it('tells an Android tablet from a phone by its shorter side', () => {
    expect(deviceNounOf({ OS: 'android', shortestSide: 412 })).toBe('phone');
    expect(deviceNounOf({ OS: 'android', shortestSide: 600 })).toBe('tablet');
    expect(deviceNounOf({ OS: 'android', shortestSide: 800 })).toBe('tablet');
  });

  it('tells the server an iPad is one, with a kind the contracts accept', () => {
    expect(deviceKindOf({ OS: 'ios', isPad: false, isTV: false })).toBe('ios');
    expect(deviceKindOf({ OS: 'ios', isPad: true, isTV: false })).toBe('ipad');
    expect(deviceKindOf({ OS: 'ios', isPad: false, isTV: true })).toBe('tv');
    expect(deviceKindOf({ OS: 'android', isTV: false })).toBe('android');
    expect(deviceKindOf({ OS: 'web' })).toBe('other');
    expect(ClientDevice.parse({ id: 'install-1', name: 'iPad', kind: deviceKindOf({ OS: 'ios', isPad: true }) }).kind).toBe('ipad');
  });

  it('reads this device from the platform', () => {
    expect([deviceNoun(), deviceKind()]).toEqual(['iPad', 'ipad']);
    platform.OS = 'android';
    expect([deviceNoun(), deviceKind()]).toEqual(['tablet', 'android']);
    Object.assign(screen, { width: 915, height: 412 });
    expect(deviceNoun()).toBe('phone');
  });
});
