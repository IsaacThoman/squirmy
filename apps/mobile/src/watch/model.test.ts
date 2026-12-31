import { describe, expect, it } from 'vitest';
import type { WatchDelivery, WatchState, WatchStatus } from '../../modules/watch';
import {
  deliveriesFooter, deliveryDetail, downloadMessage, downloadRows, offersWatch, onWatch, pendingDownloadActions, phoneContext, signedOut, statusFor, watchAction, watchDeliveries, watchKey, watchSummary,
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
    expect(downloadMessage(album, key, false)).toEqual({ t: 'download.remove', kind: 'album', id: 'album-1', title: 'Blue', accountKey: key });
  });
});

describe('watch delivery', () => {
  const queued: WatchDelivery = {
    t: 'download.remove', ...album, accountKey: key, deliveryId: 'remove-1', sentAt: 5, state: 'queued',
  };

  it('keeps a removal pending until the watch confirms it, even if the transport has delivered it', () => {
    expect([...pendingDownloadActions(watch({ deliveries: [queued] }), key)]).toEqual([[watchKey(album), 'remove']]);
    expect([...pendingDownloadActions(watch({ deliveries: [{ ...queued, state: 'unconfirmed' }] }), key)]).toEqual([[watchKey(album), 'remove']]);
    expect([...pendingDownloadActions(watch({ deliveries: [{ ...queued, state: 'accepted' }] }), key)]).toEqual([]);
    const newerAdd: WatchDelivery = { ...queued, t: 'download.add', deliveryId: 'add-2', sentAt: 10 };
    expect([...pendingDownloadActions(watch({ deliveries: [newerAdd, queued] }), key)]).toEqual([[watchKey(album), 'add']]);
  });

  it('offers recovery for queued, unconfirmed and failed items only', () => {
    expect(deliveryDetail(queued)).toEqual({ message: 'Waiting to reach your watch', canRetry: true });
    expect(deliveryDetail({ ...queued, state: 'unconfirmed' }).canRetry).toBe(true);
    expect(deliveryDetail({ ...queued, state: 'failed' }).canRetry).toBe(true);
    expect(deliveryDetail({ ...queued, state: 'held' }).canRetry).toBe(false);
    expect(deliveryDetail({ ...queued, state: 'accepted' }).canRetry).toBe(false);
  });

  it('asks to open Squirmy on the watch only while a request still waits for it', () => {
    expect(deliveriesFooter([queued])).toBe('Open Squirmy on your watch to help pending requests reach it.');
    expect(deliveriesFooter([{ ...queued, state: 'accepted' }, { ...queued, state: 'held' }])).toBeNull();
    expect(deliveriesFooter([{ ...queued, state: 'accepted' }, { ...queued, state: 'failed' }])).not.toBeNull();
    expect(deliveriesFooter([])).toBeNull();
  });

  it('shows pending sign-out when the phone changes accounts, and limits downloads to the current account', () => {
    const signingOut = { ...queued, t: 'signOut' as const, deliveryId: 'out-1' };
    expect(watchDeliveries(watch({ deliveries: [queued, signingOut] }), 'other')).toEqual([signingOut]);
    expect(pendingDownloadActions(watch({ deliveries: [queued, signingOut] }), 'other').size).toBe(0);
  });
});

describe('Settings', () => {
  it('lists only the watch’s reported downloads with their progress', () => {
    const rows = downloadRows(status({ downloads: [
      { ...album, done: 3, total: 12, bytes: 0, state: 'downloading' },
      { kind: 'liked', id: 'liked', title: 'Liked Songs', done: 40, total: 40, bytes: 180e6, state: 'done' },
      { kind: 'mix', id: 'mix-1', title: 'Daily Mix', done: 0, total: 25, bytes: 0, state: 'failed' },
    ] }));
    expect(rows.map(row => [row.title, row.detail, row.progress, row.failed])).toEqual([
      ['Blue', 'Album · 3 of 12 songs', 0.25, false],
      ['Liked Songs', 'Playlist · 40 songs · 180 MB', null, false],
      ['Daily Mix', 'Mix · Couldn’t download', null, true],
    ]);
  });

  it('says whether Squirmy runs on the watch and who it is signed in as', () => {
    expect(watchSummary(watch({ installed: false }), key)).toMatchObject({ app: 'Not Installed' });
    expect(watchSummary(watch({ reachable: true, status: status() }), key)).toEqual({ app: 'Open', account: 'isa', note: null });
    expect(watchSummary(watch({ status: status({ signedIn: false }) }), key)).toMatchObject({ app: 'Installed', account: 'Not Signed In' });
    expect(watchSummary(watch({ status: status({ accountKey: 'https://other|user-2', username: 'kai' }) }), key))
      .toMatchObject({ account: 'kai', note: expect.stringContaining('another account') });
  });
});
