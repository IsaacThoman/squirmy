// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MediaResumeRoot, { ActivityResume, keepResumeRuntime } from './MediaResumeRoot.android';

const model = vi.hoisted(() => ({
  account: 'signed in', offline: false, connection: 'connecting', owner: null as string | null, entry: 'saved song',
  resumeHere: vi.fn(() => true), settled: vi.fn(async () => true), release: vi.fn(), startTask: vi.fn(), takeResume: vi.fn(),
}));
vi.mock('@tanstack/react-query', async () => ({ QueryClientProvider: (await import('react')).Fragment }));
vi.mock('../../modules/audio-engine', () => ({ default: { startMediaResumeTask: model.startTask, takeActivityResume: model.takeResume } }));
vi.mock('../account/AccountProvider', async () => ({
  AccountProvider: (await import('react')).Fragment, createQueryClient: () => undefined, useAccountKey: () => model.account,
}));
vi.mock('../data/realtime', async () => {
  const holdOpen = () => model.release;
  return { RealtimeProvider: (await import('react')).Fragment, useRealtime: () => ({ holdOpen, offline: model.offline }) };
});
vi.mock('../data/library', async () => ({ LibraryProvider: (await import('react')).Fragment }));
vi.mock('../downloads/DownloadsProvider', async () => ({ DownloadsProvider: (await import('react')).Fragment }));
vi.mock('../streamingCache/StreamingCacheProvider', async () => ({ StreamingCacheProvider: (await import('react')).Fragment }));
vi.mock('../playback', async () => ({
  PlaybackProvider: (await import('react')).Fragment,
  usePlaybackActions: () => ({ resumeHere: model.resumeHere }), useSessionRuntime: () => ({ settled: model.settled }),
  useSessionSelection: (select: (snapshot: object) => unknown) => select({
    connection: model.connection, isActiveDevice: false,
    session: { current: { id: model.entry }, activeDeviceId: model.owner },
  }),
}));

const card = () => createElement(MediaResumeRoot, { account: 'signed in', entryId: 'saved song' });
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(model, { connection: 'connecting', offline: false, owner: null, account: 'signed in', entry: 'saved song' });
});
afterEach(cleanup);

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
