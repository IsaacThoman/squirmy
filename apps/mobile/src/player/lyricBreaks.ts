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
