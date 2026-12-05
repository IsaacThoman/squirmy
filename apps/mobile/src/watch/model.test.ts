import { describe, expect, it } from 'vitest';
import type { WatchState, WatchStatus } from '../../modules/watch';
import {
  downloadMessage, downloadRows, offersWatch, onWatch, phoneContext, requestsOfSignedIn, settleRequests, signedOut, statusFor, watchAction, watchKey, watchSummary,
} from './model';

const key = 'https://music.example.com|user-1';
const device = { id: 'phone-1', name: 'Isa’s iPhone' };
const album = { kind: 'album' as const, id: 'album-1', title: 'Blue' };
const status = (extra: Partial<WatchStatus> = {}): WatchStatus => ({
  t: 'watch.status', signedIn: true, accountKey: key, username: 'isa', deviceId: 'watch-1', downloads: [], storageBytes: 0, ...extra,
});
const watch = (extra: Partial<WatchState> = {}): WatchState => ({ supported: true, paired: true, installed: true, reachable: false, ...extra });

describe('phone.context', () => {
  it('names the account and this phone', () => {
    expect(phoneContext({ serverUrl: 'https://music.example.com', userId: 'user-1', username: 'isa', displayName: 'Isa' }, device)).toEqual({
      signedIn: true, accountKey: key, serverUrl: 'https://music.example.com', userId: 'user-1', username: 'isa', displayName: 'Isa',
      deviceId: 'phone-1', deviceName: 'Isa’s iPhone',
    });
  });

  it('says only who the phone is while signed out', () => {
    expect(phoneContext(null, device)).toEqual({ signedIn: false, deviceId: 'phone-1', deviceName: 'Isa’s iPhone' });
  });
});

describe('signing out', () => {
  it('names the accounts that were signed in and no longer are', () => {
    expect(signedOut(new Set(['a', 'b']), new Set(['b', 'c']))).toEqual(['a']);
    expect(signedOut(new Set(['a']), new Set(['a']))).toEqual([]);
  });
});

describe('the watch’s actions on a page', () => {
  it('are offered while a watch with Squirmy is paired, unless it uses another account', () => {
    expect(offersWatch(null, key)).toBe(false);
    expect(offersWatch(watch({ installed: false }), key)).toBe(false);
    expect(offersWatch(watch(), null)).toBe(false);
    // It has not said yet, or is signed out: the request waits for it.
    expect(offersWatch(watch(), key)).toBe(true);
    expect(offersWatch(watch({ status: status({ signedIn: false, accountKey: undefined }) }), key)).toBe(true);
    expect(offersWatch(watch({ status: status() }), key)).toBe(true);
    expect(offersWatch(watch({ status: status({ accountKey: 'https://other|user-2' }) }), key)).toBe(false);
  });

  it('reads the watch’s downloads only for the same account', () => {
    expect(statusFor(watch({ status: status() }), key)?.username).toBe('isa');
    expect(statusFor(watch({ status: status({ accountKey: 'https://other|user-2' }) }), key)).toBeNull();
    expect(statusFor(watch({ installed: false, status: status() }), key)).toBeNull();
  });

  it('offers removal once the watch keeps it, or was just asked to', () => {
    const kept = status({ downloads: [{ ...album, done: 10, total: 10, bytes: 1, state: 'done' }] });
    expect(onWatch(album, kept, new Map())).toBe(true);
    expect(onWatch(album, status(), new Map())).toBe(false);
    expect(onWatch(album, status(), new Map([[watchKey(album), 'add']]))).toBe(true);
    expect(onWatch(album, kept, new Map([[watchKey(album), 'remove']]))).toBe(false);
  });

  it('is worded as the menu says it', () => {
    const calls: boolean[] = [];
    const add = watchAction(false, value => calls.push(value));
    const remove = watchAction(true, value => calls.push(value));
    expect([add.title, add.icon, add.destructive]).toEqual(['Download to Apple Watch', 'applewatch', undefined]);
    expect([remove.title, remove.icon, remove.destructive]).toEqual(['Remove from Apple Watch', 'applewatch.slash', true]);
    add.onPress();
    remove.onPress();
    expect(calls).toEqual([true, false]);
  });

  it('sends the protocol’s messages', () => {
    expect(downloadMessage(album, key, true)).toEqual({ t: 'download.add', kind: 'album', id: 'album-1', title: 'Blue', accountKey: key });
    expect(downloadMessage(album, key, false)).toEqual({ t: 'download.remove', kind: 'album', id: 'album-1', accountKey: key });
  });
});

describe('requests the watch has not caught up with', () => {
  it('are dropped once its status shows them', () => {
    const requests = new Map([['album:album-1', 'add' as const], ['playlist:p', 'remove' as const], ['mix:m', 'add' as const]]);
    const next = settleRequests(requests, status({ downloads: [
      { ...album, done: 0, total: 3, bytes: 0, state: 'queued' },
      { kind: 'playlist', id: 'p', title: 'Mine', done: 1, total: 1, bytes: 1, state: 'done' },
    ] }));
    expect([...next]).toEqual([['playlist:p', 'remove'], ['mix:m', 'add']]);
    expect(settleRequests(next, status({ downloads: [{ kind: 'playlist', id: 'p', title: 'Mine', done: 1, total: 1, bytes: 1, state: 'done' }] }))).toBe(next);
  });

  it('for an account are dropped once the watch is signed in to another, which forgets them', () => {
    const requests = new Map([[key, new Map([['album:album-1', 'add' as const]])], ['other', new Map([['mix:m', 'add' as const]])]]);
    expect([...requestsOfSignedIn(requests, status()).keys()]).toEqual([key]);
    expect([...requestsOfSignedIn(requests, status({ accountKey: 'other' })).keys()]).toEqual(['other']);
    // Signed out or not heard from, the watch still holds them for their account.
    expect(requestsOfSignedIn(requests, status({ signedIn: false, accountKey: undefined }))).toBe(requests);
    expect(requestsOfSignedIn(requests, undefined)).toBe(requests);
    const mine = new Map([[key, new Map([['album:album-1', 'add' as const]])]]);
    expect(requestsOfSignedIn(mine, status())).toBe(mine);
  });
});

describe('Settings', () => {
  it('lists each download with its progress, and those still on their way', () => {
    const rows = downloadRows(status({ downloads: [
      { ...album, done: 3, total: 12, bytes: 0, state: 'downloading' },
      { kind: 'liked', id: 'liked', title: 'Liked Songs', done: 40, total: 40, bytes: 180e6, state: 'done' },
      { kind: 'mix', id: 'mix-1', title: 'Daily Mix', done: 0, total: 25, bytes: 0, state: 'failed' },
      { kind: 'track', id: 't', title: 'Gone', done: 1, total: 1, bytes: 1, state: 'done' },
    ] }), new Map([['track:t', 'remove'], ['playlist:new', 'add']]), new Map([['playlist:new', 'Road Trip']]));
    expect(rows.map(row => [row.title, row.detail, row.progress, row.failed])).toEqual([
      ['Blue', 'Album · 3 of 12 songs', 0.25, false],
      ['Liked Songs', 'Playlist · 40 songs · 180 MB', null, false],
      ['Daily Mix', 'Mix · Couldn’t download', null, true],
      ['Road Trip', 'Playlist · Waiting for your Apple Watch', null, false],
    ]);
    expect(rows[3]!.target).toEqual({ kind: 'playlist', id: 'new', title: 'Road Trip' });
  });

  it('says whether Squirmy runs on the watch and who it is signed in as', () => {
    expect(watchSummary(watch({ installed: false }), key)).toMatchObject({ app: 'Not Installed' });
    expect(watchSummary(watch({ reachable: true, status: status() }), key)).toEqual({ app: 'Open', account: 'isa', note: null });
    expect(watchSummary(watch({ status: status({ signedIn: false }) }), key)).toMatchObject({ app: 'Installed', account: 'Not Signed In' });
    expect(watchSummary(watch({ status: status({ accountKey: 'https://other|user-2', username: 'kai' }) }), key))
      .toMatchObject({ account: 'kai', note: expect.stringContaining('another account') });
  });
});
