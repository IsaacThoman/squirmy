import { describe, expect, it } from 'vitest';
import { firstScreenRows, firstScreenSections, shortestHeader } from './firstScreen';

const section = (id: string, count: number) => ({ id, songs: { tracks: Array.from({ length: count }, (_, index) => `${id}${index}`) } });

describe('first screen of a page', () => {
  it('counts the rows under the shortest header, and one more', () => {
    expect(firstScreenRows(shortestHeader + 640, 64)).toBe(11);
    expect(firstScreenRows(shortestHeader + 641, 64)).toBe(12);
    expect(firstScreenRows(100, 64)).toBe(1);
  });

  it('keeps the sections as they are when they fit', () => {
    const sections = [section('a', 3), section('b', 2)];
    expect(firstScreenSections(sections, 5)).toBe(sections);
    expect(firstScreenSections(sections, 12)).toBe(sections);
  });

  it('cuts the section the rows run out in, and leaves out the ones after it', () => {
    const sections = [section('a', 3), section('b', 4), section('c', 2)];
    const shown = firstScreenSections(sections, 5);
    expect(shown.map(item => item.id)).toEqual(['a', 'b']);
    expect(shown[0]).toBe(sections[0]);
    expect(shown[1]!.songs.tracks).toEqual(['b0', 'b1']);
    // The section is otherwise the same.
    expect(sections[1]!.songs.tracks).toHaveLength(4);
  });

  it('ends at a section boundary without an empty section after it', () => {
    const sections = [section('a', 3), section('b', 4)];
    expect(firstScreenSections(sections, 3).map(item => item.id)).toEqual(['a']);
  });
});
