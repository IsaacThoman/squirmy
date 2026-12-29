// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useEffect, type PropsWithChildren } from 'react';
import { QueryClient } from '@tanstack/react-query';
import type { LibraryIndex } from '../library-store/model';
import { track } from '../library-store/testRows';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MediaResumeRoot, { ActivityResume, keepResumeRuntime } from './MediaResumeRoot.android';

const model = vi.hoisted(() => ({
  external: true, read: vi.fn<(index: LibraryIndex) => Promise<boolean>>(), fileAllowed: vi.fn(), stop: vi.fn(),
  account: 'signed in', offline: false, connection: 'connecting', owner: null as string | null, entry: 'saved song',
  resumeHere: vi.fn(() => true), settled: vi.fn(async () => true), release: vi.fn(), startTask: vi.fn(), takeResume: vi.fn(),
}));
const song = track('saved', null);
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('../data/cache', () => ({ forgetSavedPageKeys: vi.fn() }));
vi.mock('../data/accountStorage', () => ({ accountItem: vi.fn() }));
vi.mock('../data/queries', () => ({}));
vi.mock('../library-store/database', () => ({ libraryStorage: () => ({ load: model.read }) }));
vi.mock('../downloads/database', () => ({}));
vi.mock('../downloads/files', () => ({}));
vi.mock('../streamingCache/context', () => ({ useStreamingCache: () => ({ savedTrack: () => song }) }));
vi.mock('./engine', () => ({}));
vi.mock('../../modules/audio-engine', () => ({ default: { startMediaResumeTask: model.startTask, takeActivityResume: model.takeResume } }));
vi.mock('../account/AccountProvider', async () => ({
  AccountProvider: (await import('react')).Fragment, createQueryClient: () => new QueryClient(), useAccountKey: () => model.account,
  useAccount: () => ({ state: { status: 'signedIn', server: { url: 'https://music.example', external: model.external }, user: { id: 'user' } } }),
}));
vi.mock('../data/realtime', async () => {
  const holdOpen = () => model.release;
  return { RealtimeProvider: (await import('react')).Fragment, useRealtime: () => ({
    holdOpen, offline: model.offline, onInvalidate: () => () => {}, onChanges: () => () => {},
  }) };
});
vi.mock('../data/library', async () => ({ LibraryProvider: (await import('react')).Fragment }));
vi.mock('../downloads/DownloadsProvider', async original => ({
  ...await original<typeof import('../downloads/DownloadsProvider')>(), DownloadsProvider: (await import('react')).Fragment,
}));
vi.mock('../streamingCache/StreamingCacheProvider', async () => ({ StreamingCacheProvider: (await import('react')).Fragment }));
vi.mock('../playback', async () => {
  const { useAvailabilityNow } = await import('../downloads/DownloadsProvider');
  return {
    PlaybackProvider: ({ children }: PropsWithChildren) => {
      const availability = useAvailabilityNow();
      model.fileAllowed(availability.fileAllowed(song.id));
      useEffect(() => () => { model.stop(); }, []);
      return children;
    },
    usePlaybackActions: () => ({ resumeHere: model.resumeHere }), useSessionRuntime: () => ({ settled: model.settled }),
    useSessionSelection: (select: (snapshot: object) => unknown) => select({
      connection: model.connection, isActiveDevice: false,
      session: { current: { id: model.entry }, activeDeviceId: model.owner },
    }),
  };
});

const card = () => createElement(MediaResumeRoot, { account: 'signed in', entryId: 'saved song' });
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(model, { external: true, connection: 'connecting', offline: false, owner: null, account: 'signed in', entry: 'saved song' });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('opens the socket, waits for the account and entry, and resumes once per system Play', async () => {
  const view = render(card());
  const lifetime = keepResumeRuntime();
  expect(model.startTask).toHaveBeenCalledOnce();
  expect(model.resumeHere).not.toHaveBeenCalled();
  model.connection = 'online';
  await act(async () => view.rerender(card()));
  expect(model.resumeHere).toHaveBeenCalledOnce();
  expect(model.release).toHaveBeenCalledOnce();
  view.rerender(card());
  expect(model.resumeHere).toHaveBeenCalledOnce();
  view.unmount();
  await lifetime;
});

it.each([{ account: 'another account' }, { owner: 'another phone' }, { entry: 'a new song' }])(
  'ignores a stale resumption card with %o', change => {
    Object.assign(model, { connection: 'online' }, change);
    render(card());
    expect(model.resumeHere).not.toHaveBeenCalled();
  },
);

it('continues system-started playback on foreground handoff and keeps an ordinary launch paused', async () => {
  model.connection = 'online';
  const ordinary = render(createElement(ActivityResume));
  expect(model.resumeHere).not.toHaveBeenCalled();
  ordinary.unmount();
  model.takeResume.mockReturnValueOnce({ account: 'signed in', entryId: 'saved song' });
  await act(async () => { render(createElement(ActivityResume)); });
  expect(model.resumeHere).toHaveBeenCalledOnce();
});

it('reads the saved library before resolving an older, unblocked local file on a cold Play', async () => {
  vi.useFakeTimers();
  Object.assign(model, { external: false, offline: true });
  let hydrated!: () => void;
  const reading = new Promise<void>(resolve => { hydrated = resolve; });
  model.read.mockImplementationOnce(async index => {
    await reading;
    index.putTrack({ ...song, blocked: true });
    return true;
  });
  render(card());
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(model.fileAllowed).not.toHaveBeenCalled();
  await act(async () => { hydrated(); });
  expect(model.fileAllowed).toHaveBeenCalledWith(false);
  expect(model.fileAllowed).not.toHaveBeenCalledWith(true);
});

it('hands Play to the Activity only after the old client has finished stopping the shared engine', async () => {
  model.connection = 'online';
  const background = render(card());
  await act(async () => { await model.settled.mock.results[0]?.value; });
  expect(model.resumeHere).toHaveBeenCalledOnce();
  model.takeResume.mockReturnValueOnce({ account: 'signed in', entryId: 'saved song' });
  await act(async () => { render(createElement(ActivityResume)); });
  expect(model.resumeHere).toHaveBeenCalledOnce();
  await act(async () => { background.unmount(); });
  expect(model.stop).toHaveBeenCalledOnce();
  expect(model.resumeHere).toHaveBeenCalledTimes(2);
  expect(model.stop.mock.invocationCallOrder[0]).toBeLessThan(model.resumeHere.mock.invocationCallOrder[1]!);
});

it('waits for a paused background client to detach without restarting it on launch', async () => {
  const background = render(card());
  model.fileAllowed.mockClear();
  await act(async () => { render(createElement(ActivityResume)); });
  expect(model.fileAllowed).not.toHaveBeenCalled();
  await act(async () => { background.unmount(); });
  expect(model.fileAllowed).toHaveBeenCalledOnce();
  expect(model.resumeHere).not.toHaveBeenCalled();
});

it('keeps the new headless task alive when the previous surface unmounts late', async () => {
  const old = render(card());
  const replacement = render(card());
  const lifetime = keepResumeRuntime();
  old.unmount();
  expect(keepResumeRuntime()).toBe(lifetime);
  replacement.unmount();
  await lifetime;
});
