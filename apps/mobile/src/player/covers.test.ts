import { describe, expect, it } from 'vitest';
import { coversScreen } from './covers';

const motion = ({ active = true, expanding = true, dragging = false, lead = 1 } = {}) => ({
  active: { value: active }, expanding: { value: expanding }, dragging: { value: dragging }, lead: { value: lead },
});

describe('coversScreen', () => {
  it('covers once Now Playing has opened all the way', () => {
    expect(coversScreen(motion())).toBe(true);
  });

  it('does not cover while it is still opening', () => {
    expect(coversScreen(motion({ lead: 0.6 }))).toBe(false);
  });

  it('stops covering as soon as it starts to close or a finger drags it', () => {
    expect(coversScreen(motion({ expanding: false }))).toBe(false);
    expect(coversScreen(motion({ dragging: true }))).toBe(false);
  });

  it('does not cover while it is in the mini-player', () => {
    expect(coversScreen(motion({ active: false, expanding: false, lead: 0 }))).toBe(false);
  });
});
