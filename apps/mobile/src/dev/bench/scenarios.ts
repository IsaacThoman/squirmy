import { queryKeys } from '@squirmy/contracts/runtime';
import { router, type Href } from 'expo-router';
import { Lists } from '../../../modules/lists';
import { pageHref } from '../../library/links';
import { likedId, recentId } from '../../library/collections';
import { releasesId, songsId } from '../../library/pageIds';
import { setLibraryView } from '../../library/libraryView';
import { wait, type Ctx } from './context';
import { median } from './stats';

/**
 * The scenarios of `catalogue.ts`. Each starts on Home, settled, with the session as its
 * conditions ask (see BenchRunner), and records its steps with `ctx.measure` and friends.
 */
type Scenario = (ctx: Ctx) => Promise<void>;

const page = (tab: 'home' | 'library' | 'search', kind: Parameters<typeof pageHref>[1], id: string) => pageHref(tab, kind, id);

/** Opens a page, flings it, goes back: the shape of most detail scenarios. */
async function detail(ctx: Ctx, href: Href, forget: string[], { flings = 4, tab = 'library' as const } = {}) {
  ctx.tab(tab);
  await ctx.idle();
  await ctx.open(href, { forget });
  if (flings) await ctx.fling('fling', { count: flings });
  await ctx.back();
}

/**
 * A long list flung far down: forty flings, each before the last has stopped, so the list goes
 * thousands of rows in. What paging in and holding that many rows costs (the fling phase's memory).
 */
async function deep(ctx: Ctx, href: Href, forget: string[]) {
  ctx.tab('library');
  await ctx.idle();
  await ctx.open(href, { forget });
  await ctx.fling('fling', { count: 40, pauseMs: 450 });
  await ctx.back();
}

async function sheet(ctx: Ctx, href: Href, forget: string[] = []) {
  await ctx.open(href, { forget });
  await ctx.measure('dismiss', () => router.back());
}

async function libraryCategory(ctx: Ctx, label: string, flings: number) {
  ctx.tab('library');
  await ctx.idle();
  if (ctx.has('cold')) ctx.forget('library', 'likes', 'playlists');
  await ctx.measure('category', () => ctx.find.call('TitleMenu', 'onChange', label));
  if (flings) await ctx.fling('fling', { count: flings });
}

/** Types `text` a key at a time; each key measured from its arrival to the results settled. */
async function typeMeasured(ctx: Ctx, text: string) {
  const perKey: number[] = [];
  for (const character of text) {
    const phase = await ctx.measure('key', () => ctx.gesture({ kind: 'type', text: character }), { quietMs: 250 });
    if (phase.timeToContentMs !== undefined) perKey.push(phase.timeToContentMs);
  }
  ctx.notes.keyLatencyMs = perKey;
}

/**
 * Puts the keyboard in Search's field: a tap on the app's own field (a SwiftUI text field), or,
 * with the system's search bar in the navigation bar (`SystemSearchBar`, which draws no view of
 * its own to tap), its focus.
 */
async function focusSearch(ctx: Ctx) {
  const [field] = await ctx.find.findComponent('SearchField');
  if (field) return ctx.tap({ x: field.rect.x + field.rect.width / 2, y: field.rect.y + field.rect.height / 2 });
  const input = (await ctx.find.componentProps('SystemSearchBar', { offscreen: true }).catch((): Record<string, unknown> => ({}))).inputRef as { current?: { focus(): void } | null } | undefined;
  if (!input?.current) throw new Error('No search field on screen');
  input.current.focus();
}

async function openPlayer(ctx: Ctx, name = 'open') {
  const title = await miniPlayerTitle(ctx);
  return ctx.measure(name, () => ctx.tap(title), { quietMs: 400 });
}

/** A point on the mini-player's titles (its left third: the right holds its buttons). */
async function miniPlayerTitle(ctx: Ctx) {
  const [bubble] = await ctx.find.findComponent('MiniPlayerContent');
  if (!bubble) throw new Error('Mini-player not found');
  const { rect } = bubble;
  return { x: rect.x + rect.width * 0.35, y: rect.y + rect.height / 2 };
}

async function closePlayer(ctx: Ctx, name = 'close') {
  const { width, height } = ctx.screen;
  return ctx.measure(name, () => ctx.gesture({ kind: 'drag', from: { x: width / 2, y: height * 0.3 }, to: { x: width / 2, y: height * 0.92 }, seconds: 0.22 }), { quietMs: 400 });
}

/**
 * Opens the first tile of a Library category with a real tap, as a person does: the tile hands
 * its page the summary it shows, and the page's request starts as the finger lands. `.warm`
 * opens it once first; otherwise its page is forgotten, in memory and saved.
 */
async function tapTile(ctx: Ctx, category: 'Albums' | 'Artists' | 'Playlists', kind: 'album' | 'artist' | 'playlist', flings: number, { reopen = false } = {}) {
  ctx.tab('library');
  await ctx.idle();
  await ctx.find.call('TitleMenu', 'onChange', category);
  await ctx.idle();
  const tile = await firstTile(ctx, kind);
  ctx.notes.tile = tile.id;
  if (ctx.has('warm') || reopen) {
    await ctx.tap(tile.at);
    await ctx.idle();
    router.back();
    await ctx.idle();
  } else {
    ctx.forget(tile.id);
  }
  if (reopen) {
    // The page's answers are saved a while after they arrive (`saveCache`); then forgotten in
    // memory, so the page reads what is saved, as it does the first time it opens after a launch.
    await wait(savedAfterMs);
    ctx.forgetInMemory(tile.id);
    await ctx.idle();
  }
  await ctx.measure('open', () => ctx.tap(tile.at));
  if (flings) await ctx.fling('fling', { count: flings });
  await ctx.back();
}

/** Longer than `saveCache` waits after data changes before it saves. */
const savedAfterMs = 12_000;

/** The tiles on screen in the native list named `name` (iOS), top to bottom; null where there is none. */
async function nativeTiles(ctx: Ctx, name: string) {
  const listId = ctx.find.nativeListId(name);
  if (!listId || !Lists) return null;
  return (await Lists.visibleTiles(listId)).map(({ tile, item, frame: [x, y, width, height] }) => ({ tile, item, rect: { x, y, width, height } }));
}

/** The first tile on screen that opens a page of `kind`: its id and the centre of its cover. */
async function firstTile(ctx: Ctx, kind: 'album' | 'artist' | 'playlist') {
  // In the native list every tile of a category is of its kind, but for the built-in lists.
  const native = await nativeTiles(ctx, 'library');
  if (native) {
    const hit = native.find(({ tile }) => tile !== 'liked' && tile !== 'recent');
    if (!hit) throw new Error(`No ${kind} tile on screen`);
    return { id: hit.tile, at: { x: hit.rect.x + hit.rect.width / 2, y: hit.rect.y + hit.rect.height / 2 } };
  }
  const sources = await ctx.find.findComponent('ZoomSource');
  for (const { fiber, rect } of sources.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)) {
    for (let node = fiber.return; node; node = node.return) {
      // The `ZoomLink` around the cover: its page's route, `/(tabs)/(library)/album/[id]`, and id.
      const href = (node.memoizedProps as { href?: { pathname?: string; params?: { id?: string } } } | null)?.href;
      if (!href?.pathname) continue;
      const id = href.params?.id;
      if (href.pathname.endsWith(`/${kind}/[id]`) && id && id !== 'liked' && id !== 'recent') {
        return { id, at: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } };
      }
      break;
    }
  }
  throw new Error(`No ${kind} tile on screen`);
}

/** A return to the app commits a few times with nothing to render; a loop commits thousands. */
const maxEmptyCommitsOnResume = 200;

export const scenarios: Record<string, Scenario> = {
  // Launch: BenchRunner measures it from the process start; nothing more to do.
  'launch.home': async () => undefined,

  'launch.resume': async ctx => {
    await ctx.measure('resume', () => ctx.gesture({ kind: 'background', seconds: 3 }), { quietMs: 400 });
  },

  'tabs.switch': async ctx => {
    for (let round = 0; round < 3; round++) {
      for (const tab of ['library', 'search', 'home'] as const) await ctx.measure(tab, () => ctx.tab(tab));
    }
  },

  'home.scroll': async ctx => {
    await ctx.fling('down', { count: 5 });
    await ctx.fling('up', { direction: 'down', count: 2 });
  },

  'home.rail.fling': async ctx => {
    // The native Home: its first rail's covers, flung across their middle.
    const native = await nativeTiles(ctx, 'home');
    const first = native?.find(({ item }) => item.startsWith('rail:'));
    if (first) {
      const y = first.rect.y + first.rect.height / 2;
      ctx.notes.railY = y;
      await ctx.fling('fling', { direction: 'left', count: 4, at: { x: ctx.screen.width / 2, y } });
      return;
    }
    const tiles = await ctx.find.findAll(/./);
    // The first rail: a row of tiles below the page title, found as the first text with a sibling to its right.
    const rail = tiles.find(({ rect }) => rect.y > 150 && tiles.some(other => Math.abs(other.rect.y - rect.y) < 2 && other.rect.x > rect.x + 100));
    if (!rail) throw new Error('No rail on Home');
    const y = rail.rect.y - 60;
    ctx.notes.railY = y;
    await ctx.fling('fling', { direction: 'left', count: 4, at: { x: ctx.screen.width / 2, y } });
  },

  'home.album.open': async ctx => {
    const albumId = ctx.fixture('album');
    // An album page as Home's rails open it (Home's own stack).
    await ctx.open(page('home', 'album', albumId), { forget: [albumId] });
    await ctx.back();
  },

  'library.open': async ctx => {
    if (!ctx.has('warm')) ctx.forget('library', 'likes', 'playlists');
    else { ctx.tab('library'); await ctx.idle(); ctx.tab('home'); await ctx.idle(); }
    await ctx.measure('open', () => ctx.tab('library'));
  },

  'library.albums.fling': ctx => libraryCategory(ctx, 'Albums', 5),
  'library.albums-list.fling': async ctx => {
    await libraryCategory(ctx, 'Albums', 0);
    // The Library's view is kept on the device, so the grid is put back for the runs after this
    // one. Set rather than pressed: on an iPad the button is a menu.
    const grid = { list: false, size: 'medium' } as const;
    setLibraryView(grid);
    await ctx.idle();
    await ctx.measure('list', () => setLibraryView({ ...grid, list: true }));
    await ctx.fling('fling-list', { count: 5 });
    setLibraryView(grid);
  },
  'library.artists.fling': ctx => libraryCategory(ctx, 'Artists', 5),
  'library.songs.fling': ctx => libraryCategory(ctx, 'Songs', 5),
  'library.playlists.fling': ctx => libraryCategory(ctx, 'Playlists', 3),

  'library.collection.open': async ctx => {
    await detail(ctx, '/(tabs)/(library)/collection' as Href, ['albums', 'library'], { flings: 3 });
  },

  'library.sort': async ctx => {
    ctx.tab('library');
    await ctx.idle();
    const { options, value } = await ctx.find.componentProps('LibrarySort') as { options: string[]; value: string };
    for (const sort of [...options.filter(option => option !== value).slice(0, 3), value]) {
      await ctx.measure(sort, () => ctx.find.call('LibrarySort', 'onChange', sort));
    }
  },

  'library.find.type': async ctx => {
    ctx.tab('library');
    await ctx.idle();
    await ctx.find.press('Search library');
    await ctx.idle();
    await typeMeasured(ctx, 'silver');
  },

  'detail.album.open': ctx => detail(ctx, page('library', 'album', ctx.fixture('album')), [ctx.fixture('album')], { flings: 2 }),
  'detail.album.tap': ctx => tapTile(ctx, 'Albums', 'album', 2),
  'detail.album.reopen': ctx => tapTile(ctx, 'Albums', 'album', 2, { reopen: true }),
  'detail.artist.tap': ctx => tapTile(ctx, 'Artists', 'artist', 2),
  'detail.playlist.tap': ctx => tapTile(ctx, 'Playlists', 'playlist', 2),
  'detail.album-multidisc.open': ctx => detail(ctx, page('library', 'album', ctx.fixture('albumMultiDisc')), [ctx.fixture('albumMultiDisc')], { flings: 3 }),
  'detail.album-huge.open': ctx => detail(ctx, page('library', 'album', ctx.fixture('albumHuge')), [ctx.fixture('albumHuge')], { flings: 6 }),
  'detail.album-huge.resume': async ctx => {
    ctx.tab('library');
    await ctx.idle();
    await ctx.open(page('library', 'album', ctx.fixture('albumHuge')), { forget: [ctx.fixture('albumHuge')] });
    await ctx.fling('fling', { count: 2 });
    const resume = await ctx.measure('resume', async () => {
      await ctx.gesture({ kind: 'background', seconds: 3 });
      await wait(6000);
    });
    // Store changes reaching the frozen screens once kept React retrying them for seconds after a return.
    if (resume.react.emptyCommits > maxEmptyCommitsOnResume) {
      throw new Error(`${resume.react.emptyCommits} commits that rendered nothing after the return: something on a frozen screen keeps updating`);
    }
    await ctx.back();
  },
  'detail.album.invalidations': async ctx => {
    const albumId = ctx.fixture('album');
    ctx.tab('library');
    await ctx.idle();
    await ctx.open(page('library', 'album', albumId));
    // A scan's invalidations (library/progress.ts): coalesced to one message every 500 ms.
    await ctx.measure('burst', async () => {
      for (let index = 0; index < 20; index++) {
        ctx.deps.serverInvalidate([queryKeys.library(), queryKeys.home(), queryKeys.album(albumId)]);
        await wait(500);
      }
    });
    await ctx.back();
  },
  'detail.artist.open': async ctx => {
    const artistId = ctx.fixture('artist');
    ctx.tab('library');
    await ctx.idle();
    await ctx.open(page('library', 'artist', artistId), { forget: [artistId] });
    await ctx.fling('fling', { count: 4 });
    await ctx.back();
  },
  'detail.releases.open': ctx => detail(ctx, page('library', 'releases', releasesId(ctx.fixture('artist'), 'album')), [ctx.fixture('artist')], { flings: 4 }),
  'detail.songs.open': ctx => detail(ctx, page('library', 'songs', songsId('top', ctx.fixture('artist'))), [ctx.fixture('artist')], { flings: 3 }),
  'detail.playlist-big.open': ctx => detail(ctx, page('library', 'playlist', ctx.fixture('playlistBig')), [ctx.fixture('playlistBig')], { flings: 8 }),
  'detail.playlist-big.reorder': async ctx => {
    const id = ctx.fixture('playlistBig');
    ctx.tab('library');
    await ctx.idle();
    await ctx.open(page('library', 'playlist', id));
    // Reorder is an entry of the page's ⋯ menu (a native menu, not on screen until opened; title case).
    await ctx.measure('reorder-on', () => ctx.find.press(/^Reorder songs$/i, { offscreen: true }));
    const { width, height } = ctx.screen;
    await ctx.measure('drag', () => ctx.gesture({
      kind: 'drag', from: { x: width * 0.93, y: height * 0.55 }, to: { x: width * 0.93, y: height * 0.75 }, holdSeconds: 0.3, seconds: 1.2, endHoldSeconds: 0.3,
    }));
    // While reordering, the bar shows its Done (`NavDone`) alone.
    await ctx.measure('reorder-off', () => ctx.find.call('NavDone', 'onPress'));
    await ctx.back();
  },
  'detail.playlist-small.open': ctx => detail(ctx, page('library', 'playlist', ctx.fixture('playlistSmall')), [ctx.fixture('playlistSmall')], { flings: 2 }),
  'detail.liked.open': ctx => detail(ctx, page('library', 'playlist', likedId), ['likes', likedId], { flings: 8 }),
  'detail.liked.deep': ctx => deep(ctx, page('library', 'playlist', likedId), ['likes', likedId]),
  'detail.playlist-big.deep': ctx => deep(ctx, page('library', 'playlist', ctx.fixture('playlistBig')), [ctx.fixture('playlistBig')]),
  'player.toggle.fling': async ctx => {
    ctx.tab('library');
    await ctx.idle();
    await ctx.open(page('library', 'playlist', likedId), { forget: ['likes', likedId] });
    // Pause and play every 400 ms while Liked Songs (10,000) is flung, each timed from the
    // command until the server's answer has reached JavaScript.
    const { session, actions } = ctx.deps;
    const trips: number[] = [];
    let flinging = true;
    const fling = ctx.fling('fling', { count: 6 }).finally(() => { flinging = false; });
    while (flinging) {
      await wait(400);
      const start = performance.now();
      if (session.snapshot().session.playing) actions.pause();
      else actions.play();
      if (await session.settled('command', 5000)) trips.push(Math.round(performance.now() - start));
    }
    const phase = await fling;
    if (session.snapshot().session.playing) actions.pause();
    ctx.notes.roundTrips = trips;
    ctx.phases.toggle = { ...phase, timeToContentMs: median(trips) };
    ctx.phases['toggle-worst'] = { ...phase, timeToContentMs: Math.max(0, ...trips) };
    await ctx.back();
  },
  'detail.recent.open': ctx => detail(ctx, page('library', 'playlist', recentId), ['history', recentId], { flings: 5 }),
  'detail.genre.open': async ctx => {
    ctx.tab('search');
    await ctx.idle();
    // The first of Search's genres (a genre page's id is its name).
    const { items } = await ctx.find.componentProps('GenreGrid') as { items: { id: string }[] };
    const genre = items[0]?.id;
    if (!genre) throw new Error('No genres on Search');
    ctx.notes.genre = genre;
    await ctx.open(page('search', 'genre', genre), { forget: [genre] });
    await ctx.fling('fling', { count: 3 });
    await ctx.back();
  },

  'search.type': async ctx => {
    ctx.tab('search');
    await ctx.idle();
    await focusSearch(ctx);
    await ctx.idle();
    await typeMeasured(ctx, 'silver harbo');
  },

  'search.results.fling': async ctx => {
    ctx.tab('search');
    await ctx.idle();
    await focusSearch(ctx);
    await ctx.gesture({ kind: 'type', text: 'love', perCharSeconds: 0.05 });
    await ctx.idle(600);
    // XCUITest types as a hardware keyboard, and about 2.5 s after the last key UIKit switches back
    // to the software keyboard, rebuilding it (50–100 ms on the main thread). A person typing never
    // sees that, so it happens before the flings are measured.
    await wait(3500);
    // Above the keyboard; the first fling also puts it away, as it does for a person.
    const { width, height } = ctx.screen;
    await ctx.fling('fling', { count: 5, at: { x: width / 2, y: height * 0.38 }, distance: height * 0.3 });
  },

  'player.open-close': async ctx => {
    for (let round = 0; round < 3; round++) {
      await openPlayer(ctx);
      await closePlayer(ctx);
    }
  },

  'player.skip.swipe': async ctx => {
    await openPlayer(ctx);
    const { width, height } = ctx.screen;
    // The titles under the artwork.
    const y = height * 0.62;
    for (let index = 0; index < 4; index++) {
      await ctx.measure('skip', () => ctx.gesture({ kind: 'drag', from: { x: width * 0.75, y }, to: { x: width * 0.2, y }, seconds: 0.15 }), { quietMs: 400 });
    }
    await closePlayer(ctx);
  },

  'player.backdrop.skip': async ctx => {
    await openPlayer(ctx);
    for (let index = 0; index < 5; index++) await ctx.measure('next', () => ctx.actions.next(), { quietMs: 400 });
    await closePlayer(ctx);
  },

  'player.lyrics': async ctx => {
    await openPlayer(ctx);
    await ctx.measure('lyrics-open', () => ctx.find.press(/^(Show|Hide) lyrics$/), { quietMs: 400 });
    await ctx.measure('lyrics-scroll', () => wait(15_000), { settle: false });
    await ctx.find.press(/^(Show|Hide) lyrics$/).catch(() => undefined);
    await ctx.idle();
    await closePlayer(ctx);
  },

  'player.queue': async ctx => {
    await openPlayer(ctx);
    await ctx.measure('queue-open', () => ctx.find.press('Show queue'), { quietMs: 400 });
    const { width, height } = ctx.screen;
    // The queue's list lies between the controls above it and the scrubber below (iPhone 17 Pro).
    await ctx.fling('fling', { count: 5, at: { x: width * 0.45, y: height * 0.49 }, distance: height * 0.3 });
    await ctx.fling('fling-back', { direction: 'down', count: 5, at: { x: width * 0.45, y: height * 0.49 }, distance: height * 0.3 });
    // The first row's drag handle, two rows down.
    await ctx.measure('drag', () => ctx.gesture({
      kind: 'drag', from: { x: width * 0.87, y: height * 0.35 }, to: { x: width * 0.87, y: height * 0.55 }, holdSeconds: 0.3, seconds: 1, endHoldSeconds: 0.3,
    }));
    await closePlayer(ctx);
  },

  'player.scrub': async ctx => {
    await openPlayer(ctx);
    // The position slider's 44 pt touch target, across the screen under the titles.
    const { rect } = await ctx.find.find('Playback position');
    const y = rect.y + rect.height / 2;
    const at = (fraction: number) => ({ x: rect.x + rect.width * fraction, y });
    await ctx.measure('scrub', () => ctx.gesture({ kind: 'drag', from: at(0.3), to: at(0.8), seconds: 1 }), { quietMs: 400 });
    await ctx.measure('scrub-fast', () => ctx.gesture({ kind: 'drag', from: at(0.8), to: at(0.05), seconds: 0.15 }), { quietMs: 400 });
    await closePlayer(ctx);
  },

  'player.idle': async ctx => {
    await openPlayer(ctx);
    await ctx.measure('idle', () => wait(10_000), { settle: false });
    await closePlayer(ctx);
  },

  'sheets.track-actions': ctx => sheet(ctx, { pathname: '/track-actions', params: { id: ctx.fixture('track'), albumId: ctx.fixture('albumLyrics'), playlistId: '', itemId: '' } } as Href, [ctx.fixture('track')]),
  'sheets.add-to-playlist': ctx => sheet(ctx, { pathname: '/add-to-playlist', params: { ids: ctx.fixture('track') } } as Href, ['playlists']),
  'sheets.track-info': ctx => sheet(ctx, { pathname: '/track-info', params: { id: ctx.fixture('track') } } as Href, [ctx.fixture('track')]),
  'sheets.track-credits': ctx => sheet(ctx, { pathname: '/track-credits', params: { id: ctx.fixture('track') } } as Href, [ctx.fixture('track')]),
  'sheets.account': ctx => sheet(ctx, '/account' as Href),
  'sheets.settings': ctx => sheet(ctx, '/settings' as Href, ['settings']),
  'sheets.devices': ctx => sheet(ctx, '/devices' as Href),
  'sheets.downloads': ctx => sheet(ctx, '/downloads' as Href),
  'sheets.listen-together': ctx => sheet(ctx, '/listen-together' as Href),
  'sheets.your-uploads': ctx => sheet(ctx, '/your-uploads' as Href, ['uploads']),
  'sheets.custom-mix': ctx => sheet(ctx, '/custom-mix' as Href),

  'idle.home': async ctx => {
    await ctx.measure('idle', () => wait(10_000), { settle: false });
  },
};
