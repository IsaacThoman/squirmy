import { describe, expect, it } from 'vitest';
import { keepTogether, keepWordsTogether, withBreaks } from './lyricBreaks';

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

describe('withBreaks', () => {
  it('sets a line in two at the chosen break', () => {
    expect(withBreaks('まだ帰らないひとのため', undefined, [6]).text).toBe('まだ帰らない\nひとのため');
  });

  it('breaks the words of a line timed word by word where the line breaks', () => {
    const words = [{ text: '青い', startMs: 0 }, { text: '灯台、', startMs: 1 }, { text: 'まわれ、', startMs: 2 }, { text: 'まわれ', startMs: 3 }];
    const set = withBreaks('青い灯台、まわれ、まわれ', words, [5]);
    expect(set.text).toBe('青い灯台、\nまわれ、まわれ');
    expect(set.words!.map(word => word.text).join('')).toBe(set.text);
    expect(set.words![2]).toMatchObject({ text: '\nまわれ、', startMs: 2 });
  });

  it('breaks inside a word, and leaves a line alone without breaks or with words that don\'t spell it', () => {
    expect(withBreaks('あいうえお', [{ text: 'あいうえお' }], [2]).words!.map(word => word.text)).toEqual(['あい\nうえお']);
    const words = [{ text: 'x' }];
    expect(withBreaks('あいう', words, [1])).toEqual({ text: 'あいう', words });
    expect(withBreaks('あいう', undefined, [])).toEqual({ text: 'あいう', words: undefined });
  });

  it('drops the space at a break in Korean', () => {
    expect(withBreaks('파란 등대 돌아라', undefined, [6]).text).toBe('파란 등대\n돌아라');
  });

  it('sets a break once, however it is given or wherever the words fall', () => {
    expect(withBreaks('まだ帰らないひとのため', undefined, [6, 6]).text).toBe('まだ帰らない\nひとのため');
    // An empty timed word at the break doesn't take a second one.
    const empty = withBreaks('あいうえお', [{ text: 'あいう' }, { text: '' }, { text: 'えお' }], [3]);
    expect(empty.text).toBe('あいう\nえお');
    expect(empty.words!.map(word => word.text)).toEqual(['あいう', '', '\nえお']);
    // Spaces either side of a break that run across words leave both, and the words still spell the line.
    const spaced = withBreaks('파란 등대  돌아라', [{ text: '파란 ' }, { text: '등대 ' }, { text: ' 돌아라' }], [7]);
    expect(spaced.text).toBe('파란 등대\n돌아라');
    expect(spaced.words!.map(word => word.text).join('')).toBe(spaced.text);
    // A pair of UTF-16 units before the break is kept whole.
    expect(withBreaks('🌙まだ帰らないひとのため', undefined, [8]).text).toBe('🌙まだ帰らない\nひとのため');
    expect(withBreaks('あ', undefined, [0, 1])).toEqual({ text: 'あ', words: undefined });
    expect(withBreaks('', undefined, [0])).toEqual({ text: '', words: undefined });
  });
});
