import { describe, expect, it } from 'vitest';
import { heartButton } from '../library/heart';
import { libraryToggle, playbackPositionLabel, volumePercent } from './playbackAccessibility';

describe('Android playback controls', () => {
  it('keeps the library toggle name stable as the song is saved or removed', () => {
    for (const saved of [true, false]) {
      expect(libraryToggle(heartButton(saved, 'Pale Fruit'), 'Pale Fruit')).toEqual({
        accessibilityRole: 'togglebutton', accessibilityLabel: 'In library, Pale Fruit', selected: saved,
      });
    }
    const refused = heartButton(false, 'Pale Fruit', true);
    expect(libraryToggle(refused, 'Pale Fruit').accessibilityLabel).toBe(refused.label);
  });

  it('puts elapsed time and duration together at the start of the seek control', () => {
    expect(playbackPositionLabel(55_000, 84_000)).toBe('0:55 of 1:24, Playback position');
    expect(playbackPositionLabel(0, 0)).toBe('0:00 of 0:00, Playback position');
  });

  it('gives the volume slider a percentage throughout its range', () => {
    expect([0, 0.375, 1].map(volumePercent)).toEqual(['0%', '38%', '100%']);
  });
});
