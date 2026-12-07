import { describe, expect, it } from 'vitest';
import { keepTogether, keepWordsTogether } from './lyricBreaks';

const shown = (text: string) => keepTogether(text).replaceAll('⁠', '+');

describe('keepTogether', () => {
  it('joins a Japanese phrase, breaking only after its punctuation', () => {
    expect(shown('青い灯台、まわれ、まわれ')).toBe('青+い+灯+台+、ま+わ+れ+、ま+わ+れ');
  });

  it('lets a line break before an opening bracket (never after it) and after a space', () => {
    expect(shown('夜明け「庭」')).toBe('夜+明+け「+庭+」');
    expect(shown('사랑해 너를')).toBe('사+랑+해 너+를');
  });

  it('joins timed syllables across words as the untimed line would be', () => {
    const words = ['青', 'い', '灯', '台、', 'ま', 'わ', 'れ、', 'ま', 'わ', 'れ'];
    expect(keepWordsTogether(words).join('')).toBe(keepTogether(words.join('')));
    expect(keepWordsTogether(['Blue ', 'light', 'house'])).toEqual(['Blue ', 'light', 'house']);
  });

  it('leaves Latin text alone and keeps the text otherwise as it was', () => {
    expect(keepTogether('Windows down, city blurring')).toBe('Windows down, city blurring');
    expect(keepTogether('まわれ').replaceAll('⁠', '')).toBe('まわれ');
  });
});
