/**
 * Formatting helpers for Apple TV copy, genre headings, counts and accessibility labels.
 */

const exactStylizations: Readonly<Record<string, string>> = {
  'r&b': 'R&B',
  'd&b': 'D&B',
  edm: 'EDM',
  dj: 'DJ',
  uk: 'UK',
  us: 'US',
  mpb: 'MPB',
  idm: 'IDM',
  ebm: 'EBM',
  ost: 'OST',
  'j-pop': 'J-Pop',
  'k-pop': 'K-Pop',
  'c-pop': 'C-Pop',
  'hip-hop': 'Hip-Hop',
  'lo-fi': 'Lo-Fi',
  'synth-pop': 'Synth-Pop',
  'post-punk': 'Post-Punk',
  'nu-disco': 'Nu-Disco',
  'trip-hop': 'Trip-Hop',
};

const minorWords = new Set(['of', 'and', 'in', 'the', 'for', 'to', 'on', 'at', 'by']);

function capitalizeFirst(token: string): string {
  if (!token) return token;
  return token[0]!.toLocaleUpperCase('en-US') + token.slice(1);
}

function formatSimpleToken(token: string, allowMinor: boolean): string {
  if (!token) return token;
  const match = /^([(["“]*)(.+?)([)\]"”]*)$/.exec(token);
  if (!match) return token;
  const [, lead = '', core = '', trail = ''] = match;
  const lower = core.toLowerCase();
  const styled = exactStylizations[lower];
  if (styled) return `${lead}${styled}${trail}`;
  // Preserve tokens that already carry intentional casing (mixed case, acronyms, title case).
  if (core !== lower) return token;
  if (allowMinor && minorWords.has(lower)) return `${lead}${lower}${trail}`;
  return `${lead}${capitalizeFirst(core)}${trail}`;
}

function formatAmpersandToken(token: string, allowMinor: boolean): string {
  const lower = token.toLowerCase();
  const styled = exactStylizations[lower];
  if (styled) return styled;
  if (token.includes('&') && token !== '&') {
    return token.split('&').map(part => formatSimpleToken(part, false)).join('&');
  }
  return formatSimpleToken(token, allowMinor);
}

function formatHyphenToken(token: string, allowMinor: boolean): string {
  const lower = token.toLowerCase();
  const styled = exactStylizations[lower];
  if (styled) return styled;
  if (token.includes('-') && token !== '-') {
    const parts = token.split('-');
    return parts.map((part, index) => {
      const middle = index > 0 && index < parts.length - 1;
      return formatAmpersandToken(part, middle);
    }).join('-');
  }
  return formatAmpersandToken(token, allowMinor);
}

function formatWord(word: string, isFirst: boolean): string {
  if (word.includes('/') && word !== '/') {
    return word.split('/').map(segment => formatHyphenToken(segment, false)).join('/');
  }
  return formatHyphenToken(word, !isFirst);
}

/**
 * Formats raw lowercase server genre strings into Apple Music / Squirmy Title Case while
 * preserving music acronyms, hyphenated/slashed forms and intentionally mixed-case tokens.
 */
export function genreTitle(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const words = trimmed.split(' ');
  return words.map((word, index) => {
    const prev = index > 0 ? words[index - 1] : null;
    const isStart = index === 0 || prev === '/';
    return formatWord(word, isStart);
  }).join(' ');
}

/**
 * Joins truthy trimmed parts with a single space and collapses repeated whitespace so empty
 * placeholders never create double-space labels like `"Save  to library"`.
 */
export function cleanA11yLabel(parts: readonly (string | null | undefined | false)[]): string {
  return parts
    .filter((part): part is string => typeof part === 'string')
    .map(part => part.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ');
}

/**
 * Formats sentence-case song counts for TV headers and subheaders (`"1 song"`, `"12 songs"`,
 * `"60+ songs"`), never all-caps.
 */
export function songCountSentence(count: number, hasMore = false): string {
  const formatted = count.toLocaleString('en-US');
  if (hasMore) return `${formatted}+ songs`;
  return `${formatted} ${count === 1 ? 'song' : 'songs'}`;
}
