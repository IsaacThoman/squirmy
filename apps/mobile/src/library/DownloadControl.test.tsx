// @vitest-environment jsdom
import type { TrackSummary } from '@squirmy/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/render';
import type { CollectionDownload } from '../downloads/model';

const harness = vi.hoisted(() => ({
  external: undefined as { kind: 'subsonic' | 'jellyfin'; canDownload: boolean } | undefined,
  download: undefined as CollectionDownload | undefined,
  offline: false,
  retry: vi.fn(),
  removeCollection: vi.fn(),
  showAlert: vi.fn(),
}));

vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({
    state: { status: 'signedIn', server: { url: 'https://music.example.com', external: harness.external } },
    api: null,
  }),
}));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: harness.offline }) }));
vi.mock('../downloads/DownloadsProvider', () => ({
  useCollectionDownload: () => harness.download,
  useDownloadActions: () => ({ retry: harness.retry, removeCollection: harness.removeCollection }),
  useViewer: () => null,
}));
vi.mock('./shared', () => ({ tapFeedback: vi.fn() }));
vi.mock('../dialog', () => ({ showAlert: harness.showAlert }));

import { useDownloadControl } from './DownloadControl';

const playableTrack = { id: 't1', availability: 'server' } as TrackSummary;

function capture(start = vi.fn()) {
  let result!: ReturnType<typeof useDownloadControl>;
  function Probe() {
    result = useDownloadControl('album:a1', 'Kid A', [playableTrack], start);
    return null;
  }
  render(<Probe />);
  return result;
}

beforeEach(() => {
  harness.external = undefined;
  harness.download = undefined;
  harness.offline = false;
  harness.retry.mockReset();
  harness.removeCollection.mockReset();
  harness.showAlert.mockReset();
});

describe('useDownloadControl capability gating', () => {
  it('offers Download when external account allows downloads', () => {
    harness.external = { kind: 'subsonic', canDownload: true };
    const start = vi.fn();
    const { nav } = capture(start);
    expect(nav).toMatchObject({ icon: 'arrow.down.circle', label: 'Download Kid A' });
    if (nav) nav.onPress?.();
    expect(start).toHaveBeenCalledOnce();
  });

  it('hides Download when external account disallows downloads', () => {
    harness.external = { kind: 'jellyfin', canDownload: false };
    const { nav, line } = capture();
    expect(nav).toBe(false);
    expect(line).toBe(false);
  });

  it('still lets the user remove an existing download when canDownload is false', () => {
    harness.external = { kind: 'jellyfin', canDownload: false };
    harness.download = { state: 'done', done: 10, total: 10, progress: 1, failed: 0, unavailable: 0, bytes: 100, retryable: false, wait: null, gone: false };
    const { nav } = capture();
    expect(nav).toMatchObject({ icon: 'arrow.down.circle.fill', selected: true });
    if (nav) nav.onPress?.();
    expect(harness.showAlert).toHaveBeenCalledWith(
      'Remove “Kid A” from this device?',
      expect.any(String),
      expect.any(Array),
    );
  });

  it('offers Remove instead of Retry on a failed download when canDownload is false', () => {
    harness.external = { kind: 'subsonic', canDownload: false };
    harness.download = { state: 'failed', done: 2, total: 10, progress: 0.2, failed: 8, unavailable: 0, bytes: 20, retryable: true, wait: null, gone: false };
    const { nav, line } = capture();
    expect(nav).toMatchObject({ icon: 'exclamationmark.circle', label: 'Remove Kid A from this device', failed: true });
    expect(line && line.action).toBeUndefined();
  });
});
