/**
 * Japanese, Chinese and Korean set without spaces, and Android breaks such a line between any two
 * characters: a phrase can lose its last character to the next line ("まわれ" as "まわ" and "れ").
 * `keepTogether` joins a run of those characters with word joiners (U+2060, drawn as nothing) so
 * a line breaks only where a phrase may: after a space or closing punctuation, or before an
 * opening bracket. Latin text is left as it is. A run longer than the whole line still breaks
 * where it must.
 */
const joiner = '⁠';
const cjk = /[ᄀ-ᇿ⺀-⿟　-〿぀-ヿ㄰-㆏ㇰ-ㇿ㐀-䶿一-鿿가-힯豈-﫿＀-￯]/;
/** Where a line may end: after a space or a pause. */
const breaksAfter = /[\s、。，．！？!?,.・…」』）)\]】〉》]/;
/** Where a line may start: an opening bracket. */
const breaksBefore = /[\s「『（([【〈《]/;

function joins(before: string | undefined, character: string): boolean {
  return before !== undefined && (cjk.test(before) || cjk.test(character)) && !breaksAfter.test(before) && !breaksBefore.test(character);
}

export function keepTogether(text: string): string {
  const characters = [...text];
  return characters.map((character, index) => (joins(characters[index - 1], character) ? joiner : '') + character).join('');
}

/**
 * `keepTogether` for a line timed word by word, whose words may be single syllables: each word
 * joined within, and to the word before it where the phrase runs on, so the line breaks where
 * the same text would untimed.
 */
export function keepWordsTogether(words: readonly string[]): string[] {
  return words.map((word, index) => {
    const last = index > 0 ? [...words[index - 1]!].at(-1) : undefined;
    const first = [...word][0];
    return (first !== undefined && joins(last, first) ? joiner : '') + keepTogether(word);
  });
}

/**
 * A line set at the breaks the iPhone chose for it (`LyricBreaks.balanced`, UTF-16 offsets): a
 * line break at each, without the spaces either side of it, in the line and, for a line timed word
 * by word, in the word it falls in or starts, so the line wraps the same before, while and after
 * it is sung, and its words still spell it. Words that don't spell out the line exactly keep the
 * system's breaks, as does a line without breaks.
 */
export function withBreaks<W extends { text: string }>(text: string, words: readonly W[] | undefined, breaks: readonly number[]):
  { text: string; words: readonly W[] | undefined } {
  const valid = new Set(breaks.filter(at => at > 0 && at < text.length));
  if (!valid.size || (words?.length && words.map(word => word.text).join('') !== text)) return { text, words };
  const dropped = new Set<number>();
  for (const at of valid) {
    for (let index = at - 1; index >= 0 && /\s/.test(text[index]!); index--) dropped.add(index);
    for (let index = at; index < text.length && /\s/.test(text[index]!); index++) dropped.add(index);
  }
  // The text from `from` to `to`, a break before each offset that has one. An empty word holds no
  // offset, so a break is set once, in the word that starts there or runs over it.
  const set = (from: number, to: number) => {
    let out = '';
    for (let index = from; index < to; index++) {
      if (valid.has(index)) out += '\n';
      if (!dropped.has(index)) out += text[index];
    }
    return out;
  };
  if (!words?.length) return { text: set(0, text.length), words };
  let start = 0;
  const broken = words.map(word => {
    const from = start;
    start += word.text.length;
    const made = set(from, start);
    return made === word.text ? word : { ...word, text: made };
  });
  return { text: set(0, text.length), words: broken };
}
