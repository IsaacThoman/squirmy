/**
 * Every bench scenario, named `area.screen.action`. Plain data, so the bench scripts can read it
 * too. `driver`: it needs real touches from the XCUITest gesture driver. `conditions`: the
 * suffixes it takes (`.playing`, `.nosong`, `.warm`, `.cold`; see `stats.ts`). `launch`: it
 * measures the app's own launch, so it must be the first scenario of a fresh process.
 */
export type CatalogueEntry = {
  name: string;
  description: string;
  driver?: boolean;
  launch?: boolean;
  conditions?: readonly ('playing' | 'nosong' | 'warm' | 'cold')[];
};

const play = ['playing', 'nosong'] as const;
const open = ['playing', 'nosong', 'warm', 'cold'] as const;

export const catalogue: readonly CatalogueEntry[] = [
  // Launch
  { name: 'launch.home', launch: true, description: 'Cold launch: process start to Home settled (content rendered, main thread on time); JS start, first artwork. `.cold`: freshly installed (no saved library); otherwise the saved library is there.', conditions: ['cold'] },
  { name: 'launch.resume', driver: true, description: 'Background for 3 s, then foreground: frames and work until settled.', conditions: play },

  // Tabs
  { name: 'tabs.switch', description: 'Home → Library → Search, three rounds, each switch settled.', conditions: play },

  // Home
  { name: 'home.scroll', driver: true, description: 'Five vertical flings down Home and two back up.', conditions: play },
  { name: 'home.rail.fling', driver: true, description: 'Four horizontal flings along the first rail of albums.', conditions: play },
  { name: 'home.album.open', description: 'Open the first album of a Home rail, settle, go back.', conditions: open },

  // Library
  { name: 'library.open', description: 'Switch to the Library tab with its lists forgotten: time to content.', conditions: open },
  { name: 'library.albums.fling', driver: true, description: 'Albums (grid): open the category, then fling down five times.', conditions: open },
  { name: 'library.albums-list.fling', driver: true, description: 'Albums as a list: fling down five times.', conditions: play },
  { name: 'library.artists.fling', driver: true, description: 'Artists: open the category, fling down five times.', conditions: open },
  { name: 'library.songs.fling', driver: true, description: 'Songs: open the category, fling down five times.', conditions: open },
  { name: 'library.playlists.fling', driver: true, description: 'Playlists: open the category, fling down three times.', conditions: open },
  { name: 'library.collection.open', driver: true, description: 'On this server (the server\'s music): open, settle, fling down three times.', conditions: open },
  { name: 'library.sort', description: 'Change the sort of the library list four times, each settled.', conditions: play },
  { name: 'library.find.type', driver: true, description: 'Find in your library: type a 6-letter query, per keystroke to results settled.', conditions: play },

  // Detail pages
  { name: 'detail.album.open', driver: true, description: 'Album (13 songs): open, settle, fling, back.', conditions: open },
  { name: 'detail.album.tap', driver: true, description: 'The first album of the Library\'s Albums grid, opened with a real tap (the tile hands over its summary and starts the request as the finger lands): open, settle, fling, back.', conditions: open },
  { name: 'detail.album.reopen', driver: true, description: 'The first album of the Library\'s Albums grid, opened with a real tap once, then forgotten in memory but not on the device, and tapped again: an album seen before, opened after a relaunch. Its songs and sections are marked (`react.marks`): open, settle, fling, back.', conditions: play },
  { name: 'detail.artist.tap', driver: true, description: 'The first artist of the Library\'s Artists, opened with a real tap: open, settle, fling, back.', conditions: open },
  { name: 'detail.playlist.tap', driver: true, description: 'The first playlist of the Library\'s Playlists, opened with a real tap: open, settle, fling, back.', conditions: open },
  { name: 'detail.album-multidisc.open', driver: true, description: 'Album with 3 discs: open, settle, fling, back.', conditions: open },
  { name: 'detail.album-huge.open', driver: true, description: 'Album with 80 songs: open, settle, fling, back.', conditions: open },
  { name: 'detail.album-huge.resume', driver: true, description: 'Album with 80 songs, behind it the Library tab frozen: fling, then the Home button for 3 s and back. Fails on a loop of empty commits after the return (a frozen screen kept updating).', conditions: open },
  { name: 'detail.artist.open', driver: true, description: 'Artist with ~75 releases: open, settle, fling down, fling its first rail.', conditions: open },
  { name: 'detail.releases.open', driver: true, description: 'An artist\'s releases "See all": open, settle, fling.', conditions: open },
  { name: 'detail.songs.open', driver: true, description: 'An artist\'s top songs "See all": open, settle, fling.', conditions: open },
  { name: 'detail.playlist-big.open', driver: true, description: 'Playlist of 5,000 songs: open, settle, fling down eight times.', conditions: open },
  { name: 'detail.playlist-big.reorder', driver: true, description: 'Playlist of 5,000 songs: enter Reorder, drag a row down, leave Reorder.', conditions: play },
  { name: 'detail.playlist-small.open', driver: true, description: 'Playlist of ~40 songs: open, settle, fling, back.', conditions: open },
  { name: 'detail.liked.open', driver: true, description: 'Liked Songs (10,000): open, settle, fling down eight times.', conditions: open },
  { name: 'detail.liked.deep', driver: true, description: 'Liked Songs (10,000): open, then forty flings down, each before the last has stopped: paging in and holding thousands of rows (memory at the end of the fling).', conditions: open },
  { name: 'detail.playlist-big.deep', driver: true, description: 'Playlist of 5,000 songs: open, then forty flings down, each before the last has stopped: holding thousands of rows (memory at the end of the fling).', conditions: open },
  { name: 'detail.recent.open', driver: true, description: 'Recently Played: open, settle, fling down five times.', conditions: open },
  { name: 'detail.album.invalidations', description: 'Album open over the Library tab: the server invalidates the library, Home and the album every half second for 10 s, as a scan does; requests and renders.', conditions: play },
  { name: 'detail.genre.open', driver: true, description: 'A genre from Search: open, settle, fling.', conditions: open },

  // Search
  { name: 'search.type', driver: true, description: 'Type a 12-character query one key at a time: per keystroke to results settled.', conditions: play },
  { name: 'search.results.fling', driver: true, description: 'Search results for a broad query: fling down five times, once the test keyboard has switched back to the software one.', conditions: play },

  // Player
  { name: 'player.open-close', driver: true, description: 'Tap the mini-player to open Now Playing, settle; swipe it down closed, settle. Three rounds.', conditions: play },
  { name: 'player.skip.swipe', driver: true, description: 'Now Playing: swipe the titles to skip four times (artwork and backdrop change).', conditions: play },
  { name: 'player.backdrop.skip', description: 'Now Playing open: skip five times from code, each settled.', conditions: play },
  { name: 'player.lyrics', driver: true, description: 'Open Lyrics while a synced-lyrics song plays; 15 s of auto-scroll.', conditions: ['playing'] },
  { name: 'player.toggle.fling', driver: true, description: 'Fling Liked Songs (10,000) six times while pausing and playing every 400 ms: each command timed until the server’s answer reaches JavaScript (`toggle` median, `toggle-worst`).', conditions: ['playing'] },
  { name: 'player.queue', driver: true, description: 'Open the queue (500 songs): settle, fling down five times, drag a row.', conditions: play },
  { name: 'player.idle', description: 'Now Playing open and still for 10 s: the cost of the progress ticking.', conditions: play },
  { name: 'player.scrub', driver: true, description: 'Now Playing: drag the position slowly across half the bar (1 s), then quickly back past the start (0.15 s).', conditions: play },

  // Sheets
  { name: 'sheets.track-actions', description: 'Song menu sheet: open, settle, dismiss.', conditions: open },
  { name: 'sheets.add-to-playlist', description: 'Add to playlist (40 playlists): open, settle, dismiss.', conditions: open },
  { name: 'sheets.track-info', description: 'Song info: open, settle, dismiss.', conditions: open },
  { name: 'sheets.track-credits', description: 'Song credits: open, settle, dismiss.', conditions: open },
  { name: 'sheets.account', description: 'Account sheet: open, settle, dismiss.', conditions: open },
  { name: 'sheets.settings', description: 'Settings: open, settle, dismiss.', conditions: open },
  { name: 'sheets.devices', description: 'Devices (Connect): open, settle, dismiss.', conditions: open },
  { name: 'sheets.downloads', description: 'Downloads: open, settle, dismiss.', conditions: open },
  { name: 'sheets.listen-together', description: 'Listen together: open, settle, dismiss.', conditions: open },
  { name: 'sheets.your-uploads', description: 'Your uploads: open, settle, dismiss.', conditions: open },
  { name: 'sheets.smart-playlist', description: 'New smart playlist: open, settle, dismiss.', conditions: open },

  // The app doing nothing
  { name: 'idle.home', description: 'Home settled and untouched for 10 s: background work, timers, re-renders.', conditions: play },
];

export function catalogueEntry(base: string): CatalogueEntry | undefined {
  return catalogue.find(entry => entry.name === base);
}
