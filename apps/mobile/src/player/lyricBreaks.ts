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
 * line break at each, in the line and, for a line timed word by word, in the word it falls in or
 * before, so the line wraps the same before, while and after it is sung. Words that don't spell
 * out the line exactly keep the system's breaks, as does a line without breaks.
 */
export function withBreaks<W extends { text: string }>(text: string, words: readonly W[] | undefined, breaks: readonly number[]):
  { text: string; words: readonly W[] | undefined } {
  const valid = breaks.filter(at => at > 0 && at < text.length).sort((a, b) => a - b);
  if (!valid.length || (words?.length && words.map(word => word.text).join('') !== text)) return { text, words };
  const split = (value: string, at: readonly number[]) => {
    let out = '';
    let from = 0;
    for (const offset of at) {
      out += `${value.slice(from, offset).trimEnd()}\n`;
      from = offset;
    }
    return out + value.slice(from).trimStart();
  };
  if (!words?.length) return { text: split(text, valid), words };
  let start = 0;
  const broken = words.map(word => {
    const inside = valid.filter(at => at > start && at < start + word.text.length).map(at => at - start);
    // A break where the word starts goes before it.
    const before = valid.includes(start) && start > 0;
    start += word.text.length;
    const set = split(word.text, inside);
    return before || inside.length ? { ...word, text: before ? `\n${set.trimStart()}` : set } : word;
  });
  // The words' ends before a break lose their trailing space, as the line's do.
  const fixed = broken.map((word, index) => (broken[index + 1]?.text.startsWith('\n') ? { ...word, text: word.text.trimEnd() } : word));
  return { text: split(text, valid), words: fixed };
}
