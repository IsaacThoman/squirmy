import { ApiError } from '@squirmy/client-core';
import type { PlaybackDescriptor, QueueEntry } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { resolvePlayback, type PlaybackSources } from './resolve';

const entry: QueueEntry = { id: 'c1.0', trackId: '00000000-0000-4000-8000-000000000001', albumId: null, durationMs: 1000, state: 'ready' };

function descriptor(url: string): PlaybackDescriptor {
  return {
    trackId: entry.trackId, albumId: null, fileId: '00000000-0000-4000-8000-000000000701', url, expiresAt: '2100-01-01T00:00:00.000Z',
    profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100,
    bitDepth: 16, durationMs: 1000, bytes: 1000, normalization: null,
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 1000, versionId: null }, transcodeReason: null, timing: null,
  };
}

function sources(has: { download?: boolean; staleDownload?: boolean; cache?: boolean; lesser?: boolean; server?: boolean }) {
  return {
    downloaded: vi.fn((_trackId: string, any?: boolean) => has.download || (any && has.staleDownload) ? descriptor('file:///downloads/a.flac') : null),
    cached: vi.fn((_trackId: string, _quality: string, any?: boolean) => has.cache || (any && has.lesser) ? descriptor('file:///cache/a.flac') : null),
    server: vi.fn(async () => {
      if (!has.server) throw new Error('unreachable');
      return descriptor('/api/v1/stream/a?sig=x');
    }),
  } satisfies PlaybackSources;
}

describe('where an entry plays from', () => {
  it('is a download before the cache, and the cache before the server', async () => {
    const all = sources({ download: true, cache: true, server: true });
    expect((await resolvePlayback(entry, 'original', all)).url).toBe('file:///downloads/a.flac');
    expect(all.cached).not.toHaveBeenCalled();
    expect(all.server).not.toHaveBeenCalled();

    const cached = sources({ cache: true, server: true });
    expect((await resolvePlayback(entry, 'high', cached)).url).toBe('file:///cache/a.flac');
    expect(cached.cached).toHaveBeenCalledWith(entry.trackId, 'high', false);
    expect(cached.server).not.toHaveBeenCalled();

    const neither = sources({ server: true });
    expect((await resolvePlayback(entry, 'high', neither)).url).toBe('/api/v1/stream/a?sig=x');
    expect(neither.server).toHaveBeenCalledWith(entry, 'high');
  });

  it('streams rather than play a cached copy below the quality asked for', async () => {
    const lesser = sources({ lesser: true, server: true });
    expect((await resolvePlayback(entry, 'original', lesser)).url).toBe('/api/v1/stream/a?sig=x');
  });

  it('checks a saved queue entry and checks again before a network failure can fall back to disk', async () => {
    const stale = sources({ download: true, cache: true });
    await expect(resolvePlayback(entry, 'high', { ...stale, fileAllowed: () => false }, true)).rejects.toThrow('unreachable');
    expect(stale.downloaded).not.toHaveBeenCalled();
    expect(stale.cached).not.toHaveBeenCalled();
    const limited = sources({ lesser: true });
    const fileAllowed = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    await expect(resolvePlayback(entry, 'original', { ...limited, fileAllowed })).rejects.toThrow('unreachable');
    expect(fileAllowed).toHaveBeenCalledTimes(2);
    expect(limited.cached).toHaveBeenCalledOnce();
  });

  it.each(['explicit_not_allowed', 'track_blocked', 'artist_blocked'])('honors a server refusal even with a stale local file (%s)', async code => {
    const stale = sources({ staleDownload: true, lesser: true });
    const denied = new ApiError(403, code, 'Not allowed');
    stale.server.mockRejectedValueOnce(denied);
    await expect(resolvePlayback(entry, 'original', stale)).rejects.toBe(denied);
    expect(stale.downloaded).toHaveBeenCalledTimes(1);
    expect(stale.cached).toHaveBeenCalledTimes(1);
  });

  it('plays a lesser cached copy when the server cannot be asked, and fails when there is none', async () => {
    expect((await resolvePlayback(entry, 'original', sources({ lesser: true }))).url).toBe('file:///cache/a.flac');
    await expect(resolvePlayback(entry, 'original', sources({}))).rejects.toThrow('unreachable');
  });

  it('offline, plays a lesser cached copy without asking the server', async () => {
    const offline = sources({ lesser: true, server: true });
    expect((await resolvePlayback(entry, 'original', offline, true)).url).toBe('file:///cache/a.flac');
    expect(offline.server).not.toHaveBeenCalled();
  });

  it('offline, still asks the server when nothing is on the phone', async () => {
    const nothing = sources({ server: true });
    expect((await resolvePlayback(entry, 'original', nothing, true)).url).toBe('/api/v1/stream/a?sig=x');
    expect(nothing.cached).toHaveBeenCalledWith(entry.trackId, 'original', true);
  });

  it('skips a stale download online to stream from the server, but falls back to it offline or on error', async () => {
    const online = sources({ staleDownload: true, server: true });
    expect((await resolvePlayback(entry, 'original', online, false)).url).toBe('/api/v1/stream/a?sig=x');
    expect(online.downloaded).toHaveBeenCalledWith(entry.trackId, false);

    const offline = sources({ staleDownload: true, server: true });
    expect((await resolvePlayback(entry, 'original', offline, true)).url).toBe('file:///downloads/a.flac');
    expect(offline.server).not.toHaveBeenCalled();

    const unreachable = sources({ staleDownload: true, lesser: true, server: false });
    expect((await resolvePlayback(entry, 'original', unreachable, false)).url).toBe('file:///downloads/a.flac');
  });
});
