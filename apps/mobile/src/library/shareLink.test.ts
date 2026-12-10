import { createApiClient } from '@squirmy/client-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shareLink, type ShareLinkTarget } from './shareLink';

const { platform, native, systemShare } = vi.hoisted(() => ({
  platform: { OS: 'ios', isTV: false },
  native: vi.fn(),
  systemShare: vi.fn(),
}));
let hasNativeShare = true;
vi.mock('react-native', () => ({ Platform: platform, Share: { share: systemShare } }));
vi.mock('../../modules/menus', () => ({ get shareLinkNatively() { return hasNativeShare ? native : null; } }));
vi.mock('../account/AccountProvider', () => ({}));
vi.mock('../data/realtime', () => ({}));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));

const server = 'https://music.example';
const url = server + '/s/listen';
const target: ShareLinkTarget = {
  kind: 'track', id: 'track', albumId: 'album', title: 'Harbor Lights', by: 'Pale Fruit',
  artwork: { id: 'cover', color: null, thumbhash: null },
};

describe('shareLink', () => {
  const api = createApiClient({ baseUrl: server, fetch: async () => Response.json({ url: '/s/listen' }), validate: false });

  beforeEach(() => {
    vi.clearAllMocks();
    platform.OS = 'ios';
    hasNativeShare = true;
  });

  it('shares the public URL with the song credit and 300 px artwork on iOS', async () => {
    shareLink(api, server, target, '7d');
    await vi.waitFor(() => expect(native).toHaveBeenCalledExactlyOnceWith(url, 'Harbor Lights · Pale Fruit', server + '/api/v1/art/cover/300.webp'));
    expect(systemShare).not.toHaveBeenCalled();
  });

  it('shares the title alone and no image when neither credit nor cover is available', async () => {
    shareLink(api, server, { ...target, by: null, artwork: null }, '1d');
    await vi.waitFor(() => expect(native).toHaveBeenCalledExactlyOnceWith(url, 'Harbor Lights', null));
  });

  it.each([
    ['ios', { url, message: 'Harbor Lights' }],
    ['android', { message: url }],
  ] as const)('falls back to Share.share on %s', async (os, payload) => {
    platform.OS = os;
    hasNativeShare = os !== 'ios';
    shareLink(api, server, target, 'never');
    await vi.waitFor(() => expect(systemShare).toHaveBeenCalledExactlyOnceWith(payload));
    expect(native).not.toHaveBeenCalled();
  });
});
