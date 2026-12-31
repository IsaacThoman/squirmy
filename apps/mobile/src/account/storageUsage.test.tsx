// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountChoice } from './accounts';
import type { Server } from './server';

const mocks = vi.hoisted(() => ({
  accounts: [] as AccountChoice[],
  forget: vi.fn(),
  setOptions: vi.fn(),
  forgetAccount: vi.fn(),
  downloadUsage: vi.fn(() => new Map<string, { bytes: number; count: number }>()),
  removeAccountDownloads: vi.fn(),
  removeFile: vi.fn(),
  removeStreamingCache: vi.fn(),
  showAlert: vi.fn(),
  tapFeedback: vi.fn(),
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios', isTV: false } }));
vi.mock('../downloads/database', () => ({
  downloadUsage: mocks.downloadUsage,
  removeAccountDownloads: mocks.removeAccountDownloads,
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useDownloadManager: () => ({ setOptions: mocks.setOptions, removeAll: vi.fn() }),
  useDownloadsSummary: () => null,
}));
vi.mock('../downloads/files', () => ({ downloadFiles: () => ({ remove: mocks.removeFile }) }));
vi.mock('../library/shared', () => ({ tapFeedback: mocks.tapFeedback }));
vi.mock('../streamingCache/context', () => ({
  useStreamingCache: () => ({ forgetAccount: mocks.forgetAccount, subscribe: () => () => undefined, summary: () => null }),
}));
vi.mock('../streamingCache/database', () => ({
  cacheUsage: () => new Map(),
  removeStreamingCache: mocks.removeStreamingCache,
}));
vi.mock('./AccountProvider', () => ({
  useAccount: () => ({ accounts: mocks.accounts, forget: mocks.forget }),
}));
vi.mock('../thisDevice', () => ({ deviceNoun: () => 'iPhone' }));
vi.mock('../dialog', () => ({ showAlert: mocks.showAlert }));

import { useRemoveAccount } from './storageUsage';

const server: Server = {
  url: 'https://music.example.com',
  name: 'Squirmy',
  version: '1.4.0',
  newAccounts: 'approval',
  pendingMessage: '',
  wantlistEnabled: false,
  sharingEnabled: true,
};

const currentAccount: AccountChoice = {
  key: 'https://music.example.com|u1',
  id: 'a1',
  server,
  user: { id: 'u1', username: 'isaac', displayName: null, role: 'admin', canUpload: true, canAcquire: true, createdAt: '2026-01-01T00:00:00Z', disabled: false, explicitRestricted: false, allowsExplicit: true, blockedArtistIds: [] },
  usedAt: 2,
  signedIn: true,
  current: true,
};

const otherAccount: AccountChoice = {
  key: 'https://music.example.com|u2',
  id: 'a2',
  server,
  user: { id: 'u2', username: 'apple-demo', displayName: null, role: 'member', canUpload: false, canAcquire: false, createdAt: '2026-01-01T00:00:00Z', disabled: false, explicitRestricted: false, allowsExplicit: true, blockedArtistIds: [] },
  usedAt: 1,
  signedIn: false,
  current: false,
};

beforeEach(() => {
  mocks.accounts = [currentAccount, otherAccount];
  mocks.forget.mockClear();
  mocks.setOptions.mockClear();
  mocks.forgetAccount.mockClear();
  mocks.downloadUsage.mockReset().mockReturnValue(new Map([[currentAccount.key, { bytes: 100, count: 1 }]]));
  mocks.removeAccountDownloads.mockClear();
  mocks.removeFile.mockClear();
  mocks.removeStreamingCache.mockClear();
  mocks.showAlert.mockClear();
  mocks.tapFeedback.mockClear();
});

describe('useRemoveAccount', () => {
  it('ignores the current account', () => {
    const { result } = renderHook(() => useRemoveAccount());
    act(() => result.current(currentAccount));
    expect(mocks.showAlert).not.toHaveBeenCalled();
  });

  it('identifies the library and address when removing one of two matching external profiles', () => {
    const music: Server = {
      ...server, name: 'Studio Plex', protocol: 'plex',
      external: {
        kind: 'plex', userId: '1', username: 'alex', serverName: 'Studio Plex', version: '1',
        deviceId: 'tv', canDownload: true, libraryId: '2', libraries: [{ id: '2', name: 'Archive' }],
      },
    };
    const target = { ...otherAccount, server: music };
    mocks.accounts = [{ ...currentAccount, server: { ...music, url: 'https://other.example.com' } }, target];
    const { result } = renderHook(() => useRemoveAccount());
    act(() => result.current(target));
    expect(mocks.showAlert.mock.calls[0]![1]).toContain('Studio Plex · Archive · music.example.com');
    expect(mocks.forget).not.toHaveBeenCalled();
  });

  it('asks for confirmation and removes downloads, cache and account data on confirm', () => {
    const onRemoved = vi.fn();
    const { result } = renderHook(() => useRemoveAccount(onRemoved));
    act(() => result.current(otherAccount));

    expect(mocks.tapFeedback).toHaveBeenCalledTimes(1);
    expect(mocks.showAlert).toHaveBeenCalledWith(
      'Remove apple-demo from this iPhone?',
      'This iPhone forgets apple-demo on Squirmy, with its downloads, streaming cache and saved library. You can sign in again at any time.',
      [
        { text: 'Cancel', style: 'cancel' },
        expect.objectContaining({ text: 'Remove Account', style: 'destructive' }),
      ],
    );

    const buttons = mocks.showAlert.mock.calls[0]![2] as { onPress?: () => void }[];
    act(() => buttons[1]!.onPress?.());

    expect(mocks.removeAccountDownloads).toHaveBeenCalledWith(otherAccount.key, mocks.removeFile);
    expect(mocks.forgetAccount).toHaveBeenCalledWith(otherAccount.key);
    expect(mocks.forget).toHaveBeenCalledWith(otherAccount.key);
    expect(mocks.setOptions).toHaveBeenCalledWith({ otherBytes: 0 });
    expect(onRemoved).toHaveBeenCalledTimes(1);
  });
});
