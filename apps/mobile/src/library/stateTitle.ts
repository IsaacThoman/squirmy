/**
 * The words of the app's own empty, error and offline titles, capitalised on the iPhone and iPad.
 * Shared titles are sentence case (Android's and the TV's); iOS draws them in title case, as
 * `ContentUnavailableView`'s are ("No Songs Yet", "Couldn’t Load Your Music").
 */
const stateWords = new Set([
  'album', 'albums', 'app', 'artist', 'artists', 'available', 'can’t', 'catalog', 'couldn’t', 'downloads', 'empty', 'everything',
  'find', 'fit', 'folder', 'found', 'genres', 'here', 'history', 'is', 'isn’t', 'library', 'liked', 'listed', 'load', 'looking',
  'lyrics', 'matches', 'mix', 'mixes', 'music', 'no', 'not', 'nothing', 'now', 'offline', 'page', 'passkeys', 'played', 'plays',
  'playlist', 'playlists', 'releases', 'results', 'right', 'scrobbling', 'search', 'server', 'server’s', 'settings', 'something',
  'song', 'songs', 'still', 'these', 'this', 'top', 'unavailable', 'went', 'wrong', 'yet', 'you’re', 'your',
]);

/** Short words that stay lower case inside a title, as Apple's do ("Still Looking for the Songs"). */
const minorWords = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);

/**
 * `title` in Apple's title case: each of the app's own words capitalised, the short ones within it
 * left lower case. A word it doesn't know (a genre's or an artist's name) stays as written.
 */
export function stateTitle(title: string): string {
  return title.split(' ').map((word, index) => {
    if (index > 0 && minorWords.has(word)) return word;
    if (!stateWords.has(word) && !(index === 0 && minorWords.has(word))) return word;
    return word[0]!.toUpperCase() + word.slice(1);
  }).join(' ');
}
