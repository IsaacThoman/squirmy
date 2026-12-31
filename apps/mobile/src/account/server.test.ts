import type { FetchLike } from '@squirmy/client-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectError, externalServer, fetchWithTimeout, findServer, preferredResult, profileServerSummary, reachedRoot, serverSummary } from './server';

/** `redirectedTo` is the root the answer finally came from; `afterMs` delays it, and `hang` never answers. */
type Answer = { status: number; body: unknown; redirectedTo?: string; afterMs?: number } | 'unreachable' | 'hang';

/** Answers `GET <root>/api/v1/setup/status` per root and records which roots were asked. */
function serve(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const aborted: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    const root = url.replace(/\/api\/v1\/setup\/status$/, '');
    asked.push(root);
    const answer = answers[root] ?? 'unreachable';
    if (answer === 'unreachable') throw new TypeError('Network request failed');
    const signal = init.signal as AbortSignal | undefined;
    if (answer === 'hang' || answer.afterMs) {
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          aborted.push(root);
          reject(new TypeError('Aborted'));
        };
        if (signal?.aborted) return abort();
        if (answer !== 'hang') setTimeout(resolve, answer.afterMs);
        signal?.addEventListener('abort', abort);
      });
    }
    if (answer === 'hang') throw new TypeError('Aborted');
    return {
      ok: answer.status < 400,
      status: answer.status,
      statusText: '',
      url: `${answer.redirectedTo ?? root}/api/v1/setup/status`,
      text: async () => typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body),
    };
  };
  return { asked, aborted, fetch };
}

afterEach(() => {
  vi.useRealTimers();
});

const status = {
  needsSetup: false, version: '1.4.0', serverName: 'Home', newAccounts: 'approval' as const, pendingMessage: 'Hang on.', wantlistEnabled: false, sharingEnabled: false,
  passkeysAvailable: false, ssoName: null, passwordLoginEnabled: true,
};

async function failure(promise: Promise<unknown>): Promise<ConnectError> {
  const error = await promise.then(() => null, (reason: unknown) => reason);
  if (!(error instanceof ConnectError)) throw new Error(`Expected a ConnectError, got ${String(error)}`);
  return error;
}

describe('findServer', () => {
  it('returns the server name and version', async () => {
    const { asked, fetch } = serve({ 'https://music.example.com': { status: 200, body: status } });
    await expect(findServer('music.example.com/', fetch)).resolves.toEqual({
      url: 'https://music.example.com', name: 'Home', version: '1.4.0', newAccounts: 'approval' as const, pendingMessage: 'Hang on.', wantlistEnabled: false, sharingEnabled: false,
    });
    expect(asked).toEqual(['https://music.example.com', 'http://music.example.com']);
  });

  it('shows the wantlist only when the server says it is on', async () => {
    const { fetch } = serve({ 'https://music.example.com': { status: 200, body: { ...status, wantlistEnabled: true } } });
    await expect(findServer('music.example.com', fetch)).resolves.toMatchObject({ wantlistEnabled: true });
  });

  it('falls back to http when https is unreachable', async () => {
    const { asked, fetch } = serve({ 'http://192.168.1.20:4747': { status: 200, body: status } });
    await expect(findServer('192.168.1.20:4747', fetch)).resolves.toMatchObject({ url: 'http://192.168.1.20:4747' });
    expect(asked).toEqual(['https://192.168.1.20:4747', 'http://192.168.1.20:4747']);
  });

  it('keeps the https address an http address redirects to', async () => {
    const { fetch } = serve({ 'http://music.example.com': { status: 200, body: status, redirectedTo: 'https://music.example.com' } });
    await expect(findServer('http://music.example.com', fetch)).resolves.toMatchObject({ url: 'https://music.example.com' });
  });

  it('prefers https when both answer, even when http answers first', async () => {
    const { fetch } = serve({
      'https://192.168.1.20:4747': { status: 200, body: status, afterMs: 30 },
      'http://192.168.1.20:4747': { status: 200, body: status },
    });
    await expect(findServer('192.168.1.20:4747', fetch)).resolves.toMatchObject({ url: 'https://192.168.1.20:4747' });
  });

  it('takes http without waiting out an https address that never answers', async () => {
    vi.useFakeTimers();
    const { aborted, fetch } = serve({ 'https://192.168.1.20:4747': 'hang', 'http://192.168.1.20:4747': { status: 200, body: status } });
    const found = findServer('192.168.1.20:4747', fetch);
    await vi.advanceTimersByTimeAsync(1500);
    await expect(found).resolves.toMatchObject({ url: 'http://192.168.1.20:4747' });
    expect(aborted).toEqual(['https://192.168.1.20:4747']);
  });

  it('stops asking when cancelled', async () => {
    const { aborted, fetch } = serve({ 'https://music.example.com': 'hang', 'http://music.example.com': 'hang' });
    const controller = new AbortController();
    const found = failure(findServer('music.example.com', fetch, controller.signal));
    controller.abort();
    expect(await found).toMatchObject({ problem: 'cancelled' });
    expect(aborted.sort()).toEqual(['http://music.example.com', 'https://music.example.com']);
  });

  it('says when nothing answers', async () => {
    const { fetch } = serve({});
    expect(await failure(findServer('music.example.com', fetch))).toMatchObject({ problem: 'unreachable', message: expect.stringMatching(/Couldn’t reach music.example.com/) });
  });

  it('prefers a server that answered over one that did not', async () => {
    const { fetch } = serve({ 'https://example.com': { status: 404, body: '<html>Not found</html>' } });
    expect(await failure(findServer('example.com', fetch))).toMatchObject({ problem: 'notSquirmy' });
  });

  it('rejects answers that are not a setup status', async () => {
    const { fetch } = serve({ 'https://example.com': { status: 200, body: { hello: 'world' } } });
    expect(await failure(findServer('https://example.com', fetch))).toMatchObject({ problem: 'notSquirmy' });
  });

  it('reports server errors', async () => {
    const { fetch } = serve({ 'https://music.example.com': { status: 502, body: 'Bad gateway' } });
    expect(await failure(findServer('https://music.example.com', fetch))).toMatchObject({ problem: 'serverError' });
  });

  it('asks to finish setup in a browser, with the address', async () => {
    const { asked, fetch } = serve({ 'https://music.example.com': { status: 200, body: { ...status, needsSetup: true } } });
    expect(await failure(findServer('music.example.com', fetch))).toMatchObject({ problem: 'needsSetup', url: 'https://music.example.com', version: '1.4.0' });
    expect(asked).toContain('https://music.example.com');
  });

  it('rejects an invalid address without a request', async () => {
    const { asked, fetch } = serve({});
    expect(await failure(findServer('not an address', fetch))).toMatchObject({ problem: 'invalid' });
    expect(asked).toEqual([]);
  });
});

describe('reachedRoot', () => {
  it('uses the root a redirect ended at', () => {
    expect(reachedRoot('http://music.example.com', 'https://music.example.com/api/v1/setup/status')).toBe('https://music.example.com');
    expect(reachedRoot('http://example.com/squirmy', 'https://home.example.com/squirmy/api/v1/setup/status?x=1')).toBe('https://home.example.com/squirmy');
  });

  it('keeps the requested root when the response does not say where it came from', () => {
    expect(reachedRoot('http://music.example.com', undefined)).toBe('http://music.example.com');
    expect(reachedRoot('http://music.example.com', '')).toBe('http://music.example.com');
    expect(reachedRoot('http://music.example.com', 'https://music.example.com/login')).toBe('http://music.example.com');
  });
});

describe('preferredResult', () => {
  const later = <T,>(value: T, ms: number) => new Promise<T>(resolve => setTimeout(() => resolve(value), ms));
  const good = (value: string) => value.startsWith('ok');

  it('takes the first attempt as soon as it is good', async () => {
    vi.useFakeTimers();
    const result = preferredResult([later('ok https', 10), later('ok http', 5000)], good, 1500);
    await vi.advanceTimersByTimeAsync(10);
    await expect(result).resolves.toBe('ok https');
  });

  it('waits a little for the first attempt after a later one is good', async () => {
    vi.useFakeTimers();
    const result = preferredResult([later('ok https', 1000), later('ok http', 10)], good, 1500);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toBe('ok https');
  });

  it('gives up on a slow first attempt after the grace period', async () => {
    vi.useFakeTimers();
    let settled: string | undefined;
    void preferredResult([later('ok https', 4000), later('ok http', 10)], good, 1500).then(value => { settled = value; });
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(510);
    expect(settled).toBe('ok http');
  });

  it('takes a later attempt at once when the first has failed', async () => {
    vi.useFakeTimers();
    const result = preferredResult([later('failed', 5), later('ok http', 10)], good, 1500);
    await vi.advanceTimersByTimeAsync(10);
    await expect(result).resolves.toBe('ok http');
  });

  it('resolves to undefined once every attempt has failed', async () => {
    await expect(preferredResult([Promise.resolve('failed'), Promise.resolve('also failed')], good, 1500)).resolves.toBeUndefined();
    await expect(preferredResult([], good, 1500)).resolves.toBeUndefined();
  });
});

describe('external music server addresses', () => {
  it('distinguishes identically named profiles without repeating the protocol or an unneeded address', () => {
    const server = {
      ...externalServer('music.example.com', 'plex'), name: 'Studio Plex',
      external: {
        kind: 'plex' as const, userId: '1', username: 'alex', serverName: 'Studio Plex', version: '1',
        deviceId: 'tv', canDownload: true, libraryId: '1',
        libraries: [{ id: '1', name: 'Music' }, { id: '2', name: 'Archive' }],
      },
    };
    const archive = { ...server, external: { ...server.external, libraryId: '2' } };
    expect(profileServerSummary(server, [archive, server])).toBe('Studio Plex · Music');
    expect(profileServerSummary(server, [{ ...server, url: 'https://second.example.com' }])).toBe('Studio Plex · Music · music.example.com');
    expect(serverSummary({ ...server, name: 'Navidrome', external: { ...server.external, kind: 'subsonic', libraryId: undefined } }))
      .toBe('Navidrome · OpenSubsonic · All Music Folders');
  });

  it('keeps a reverse proxy prefix and removes pasted client suffixes', () => {
    expect(externalServer('http://localhost:32400/web/index.html#!/home', 'plex')).toMatchObject({
      url: 'http://localhost:32400', protocol: 'plex', name: 'Plex',
    });
    expect(externalServer('music.example.com/emby/web/', 'emby').url).toBe('https://music.example.com/emby');
    expect(externalServer('music.example.com/nav/rest/', 'subsonic')).toMatchObject({
      url: 'https://music.example.com/nav', protocol: 'subsonic', newAccounts: 'off',
    });
    expect(externalServer('http://[::1]:8096/jellyfin/web/index.html#!/home.html', 'jellyfin').url)
      .toBe('http://[::1]:8096/jellyfin');
  });

  it('rejects embedded credentials and strips query secrets', () => {
    expect(() => externalServer('https://user:secret@music.example.com', 'subsonic')).toThrow(ConnectError);
    expect(externalServer('https://music.example.com/?api_key=secret', 'jellyfin').url).toBe('https://music.example.com');
  });
});

describe('fetchWithTimeout', () => {
  const init = { method: 'GET', headers: {}, credentials: 'omit' as const };

  it('returns response metadata and body and clears timers on completion', async () => {
    vi.useFakeTimers();
    const outer = new AbortController();
    const removeSpy = vi.spyOn(outer.signal, 'removeEventListener');
    const base = vi.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      url: 'https://music.example.com/api/v1/setup/status',
      text: async () => '{"ok":true}',
    }) as Response);

    const response = await fetchWithTimeout(5000, base)('https://music.example.com/api/v1/setup/status', { ...init, signal: outer.signal });
    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect((response as { url?: string }).url).toBe('https://music.example.com/api/v1/setup/status');
    await expect(response.text()).resolves.toBe('{"ok":true}');
    expect(vi.getTimerCount()).toBe(0);
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('keeps the timeout armed through response.text() when a body stalls after headers arrive', async () => {
    vi.useFakeTimers();
    let seenSignal: AbortSignal | undefined;
    const base = vi.fn<typeof fetch>(async (_url, reqInit) => {
      seenSignal = reqInit?.signal ?? undefined;
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://music.example.com/api/v1/setup/status',
        // Simulates a stalled cellular body read that never resolves on its own.
        text: () => new Promise<string>(() => undefined),
      } as Response;
    });

    const request = fetchWithTimeout(1000, base)('https://music.example.com/api/v1/setup/status', init);
    const settled = request.then(() => 'resolved', () => 'rejected');

    await vi.advanceTimersByTimeAsync(999);
    expect(seenSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(seenSignal?.aborted).toBe(true);
    await expect(settled).resolves.toBe('rejected');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a stalled response.text() immediately when the caller signal aborts', async () => {
    vi.useFakeTimers();
    const outer = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const base = vi.fn<typeof fetch>(async (_url, reqInit) => {
      seenSignal = reqInit?.signal ?? undefined;
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://music.example.com/api/v1/setup/status',
        text: () => new Promise<string>((_resolve, reject) => {
          reqInit?.signal?.addEventListener('abort', () => reject(new TypeError('Aborted')));
        }),
      } as Response;
    });

    const request = fetchWithTimeout(10_000, base)('https://music.example.com/api/v1/setup/status', { ...init, signal: outer.signal });
    const settled = request.then(() => 'resolved', () => 'rejected');
    await Promise.resolve();
    outer.abort();

    expect(seenSignal?.aborted).toBe(true);
    await expect(settled).resolves.toBe('rejected');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects immediately without calling base when the caller signal is already aborted', async () => {
    vi.useFakeTimers();
    const outer = new AbortController();
    outer.abort();
    const base = vi.fn<typeof fetch>();

    await expect(fetchWithTimeout(5000, base)('https://music.example.com', { ...init, signal: outer.signal })).rejects.toBeDefined();
    expect(base).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails findServer as unreachable when a server sends headers and stalls the body', async () => {
    vi.useFakeTimers();
    const base = vi.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      url: 'https://music.example.com/api/v1/setup/status',
      text: () => new Promise<string>(() => undefined),
    }) as Response);

    const search = failure(findServer('https://music.example.com', fetchWithTimeout(500, base)));
    await vi.advanceTimersByTimeAsync(500);
    expect(await search).toMatchObject({ problem: 'unreachable' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
