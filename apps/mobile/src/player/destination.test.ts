import { describe, expect, it } from 'vitest';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import { playbackDestination } from './destination';

const phone = { icon: 'iphone', name: 'This iPhone' };
const airpods = { icon: 'airpods.pro', name: 'Isa’s AirPods Pro' };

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
