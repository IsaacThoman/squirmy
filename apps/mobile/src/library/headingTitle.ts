/** Words Apple's title case leaves lowercase unless they start the title. */
const minorWords = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'for', 'on', 'at', 'to', 'by', 'of', 'in', 'up', 'as', 'from', 'with']);

/**
 * The words of the server's own section titles and the app's own labels ("Made for you", "Your
 * top artists", "Because you listened to …", "Recently played"). Only these are capitalised: a
 * name inside a title ("Because you listened to bôa") is the artist's and stays as written.
 */
const headingWords = new Set([
  'made', 'you', 'your', 'top', 'artists', 'artist', 'rediscover', 'most', 'played', 'jump', 'back', 'playlists', 'mixes', 'mix',
  'new', 'releases', 'this', 'server', 'wantlist', 'because', 'listened', 'recently', 'added', 'songs', 'albums', 'more', 'like',
  'similar', 'appears', 'singles', 'title', 'year', 'saved', 'pinned', 'result', 'results', 'viewed', 'everything', 'words',
]);

/**
 * `title` (sentence case, as the server and Android write it) in Apple's title case, as iOS
 * labels section headers and menu choices (`docs/ios-design.md`, Copy): each of its own words
 * capitalised but the short ones within it. A title with a word it doesn't know past the first
 * keeps that word as it is, so a name stays the artist's.
 */
export function headingTitle(title: string): string {
  return title.split(' ').map((word, index) => {
    if (!headingWords.has(word) && !minorWords.has(word)) return word;
    if (index > 0 && minorWords.has(word)) return word;
    return word[0]!.toUpperCase() + word.slice(1);
  }).join(' ');
}
