import { ClientDevice } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { deviceKind, deviceKindOf, deviceNoun, deviceNounOf } from './thisDevice';

const platform = vi.hoisted(() => ({ OS: 'ios', isPad: true, isTV: false }));
vi.mock('react-native', () => ({ Platform: platform }));

describe('this device', () => {
  it('tells an iPad from an iPhone, and the Apple TV from both', () => {
    expect(deviceNounOf({ OS: 'ios', isPad: false, isTV: false })).toBe('iPhone');
    expect(deviceNounOf({ OS: 'ios', isPad: true, isTV: false })).toBe('iPad');
    // tvOS reports its OS as `ios` too.
    expect(deviceNounOf({ OS: 'ios', isPad: false, isTV: true })).toBe('Apple TV');
    expect(deviceNounOf({ OS: 'android', isTV: false })).toBe('phone');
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
  });
});
