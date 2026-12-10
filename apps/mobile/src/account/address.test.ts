import { describe, expect, it } from 'vitest';
import { appVersion, displayAddress, isExposedHttp, parseServerAddress, serverHost, serverVersion, shownServerVersion, socketAddress } from './address';

describe('parseServerAddress', () => {
  it('tries https before http when the scheme is missing', () => {
    expect(parseServerAddress('music.example.com')).toEqual({
      ok: true, candidates: ['https://music.example.com', 'http://music.example.com'],
    });
  });

  it('keeps an explicit scheme and port, and drops trailing slashes', () => {
    expect(parseServerAddress(' http://192.168.1.20:4747/ ')).toEqual({ ok: true, candidates: ['http://192.168.1.20:4747'] });
    expect(parseServerAddress('HTTPS://Music.Example.com///')).toEqual({ ok: true, candidates: ['https://music.example.com'] });
  });

  it('tries both schemes for a bare address with a port', () => {
    expect(parseServerAddress('nas:4747')).toEqual({ ok: true, candidates: ['https://nas:4747', 'http://nas:4747'] });
  });

  it('keeps a reverse proxy path but not the API prefix, query or fragment', () => {
    expect(parseServerAddress('https://home.example.com/squirmy/api/v1/?x=1#top')).toEqual({
      ok: true, candidates: ['https://home.example.com/squirmy'],
    });
  });

  it('accepts IPv6 literals', () => {
    expect(parseServerAddress('http://[fd00::2]:4747')).toEqual({ ok: true, candidates: ['http://[fd00::2]:4747'] });
  });

  it('rejects what is not an address', () => {
    expect(parseServerAddress('   ').ok).toBe(false);
    expect(parseServerAddress('ftp://music.example.com').ok).toBe(false);
    expect(parseServerAddress('music example').ok).toBe(false);
    expect(parseServerAddress('music.example.com:99999').ok).toBe(false);
    expect(parseServerAddress('user@music.example.com').ok).toBe(false);
    expect(parseServerAddress('-music.example.com').ok).toBe(false);
  });
});

describe('displayAddress', () => {
  it('hides https but keeps http visible', () => {
    expect(displayAddress('https://music.example.com')).toBe('music.example.com');
    expect(displayAddress('http://192.168.1.20:4747')).toBe('http://192.168.1.20:4747');
  });
});

describe('isExposedHttp', () => {
  it('ignores https and local or private hosts', () => {
    for (const url of [
      'https://music.example.com', 'http://localhost:4747', 'http://nas:4747', 'http://music.local',
      'http://192.168.1.20:4747', 'http://10.0.0.4', 'http://172.20.1.1', 'http://100.101.102.103', 'http://[fd00::2]:4747',
    ]) expect(isExposedHttp(url), url).toBe(false);
  });

  it('flags plain http to public hosts', () => {
    for (const url of ['http://music.example.com', 'http://8.8.8.8:4747', 'http://172.32.0.1']) {
      expect(isExposedHttp(url), url).toBe(true);
    }
  });
});

describe('socketAddress', () => {
  it('connects to the origin, under any reverse proxy prefix', () => {
    expect(socketAddress('http://192.168.1.20:4747')).toEqual({ origin: 'http://192.168.1.20:4747', path: '/socket.io' });
    expect(socketAddress('https://home.example.com/squirmy')).toEqual({ origin: 'https://home.example.com', path: '/squirmy/socket.io' });
    expect(socketAddress('http://[fd00::2]:4747/a/b/')).toEqual({ origin: 'http://[fd00::2]:4747', path: '/a/b/socket.io' });
  });
});

describe('serverVersion', () => {
  it('reads as a version, not a second name', () => {
    expect(serverVersion('1.4.0')).toBe('Version 1.4.0');
    expect(serverVersion('dev')).toBe('Development build');
  });
});

describe('appVersion', () => {
  it('says the version and the build', () => {
    expect(appVersion('1.2.0', '34')).toBe('1.2.0 (34)');
    expect(appVersion('1.2.0', null)).toBe('1.2.0');
    expect(appVersion(undefined, undefined)).toBe('');
  });
});

describe('serverHost', () => {
  it('keeps the host alone, without scheme or port', () => {
    expect(serverHost('http://localhost:4012')).toBe('localhost');
    expect(serverHost('https://music.example.com')).toBe('music.example.com');
    expect(serverHost('http://[::1]:4747')).toBe('[::1]');
  });

  it('keeps a reverse proxy’s path', () => {
    expect(serverHost('https://home.example.com/squirmy/')).toBe('home.example.com/squirmy');
  });
});

describe('shownServerVersion', () => {
  it('calls a build from source a development build, without its commit', () => {
    expect(shownServerVersion('dev+b994f28f8')).toBe('Development build');
    expect(shownServerVersion('dev')).toBe('Development build');
    expect(shownServerVersion('1.4.0')).toBe('Version 1.4.0');
  });
});
