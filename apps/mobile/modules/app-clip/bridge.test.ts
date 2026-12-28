import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const bridgeModule = (await import(new URL('../../../clip/bridge/bridge.js', import.meta.url).href)) as {
  isPublicHostname: (raw: string) => boolean;
  parseBridgePath: (pathname: string) =>
    | { kind: 'home' }
    | { kind: 'invalid' }
    | { kind: 'invite'; authority: string; origin: string; token: string; url: string };
};

const buildModule = (await import(new URL('../../../clip/bridge/build.mjs', import.meta.url).href)) as {
  buildBridgeSite: (options: {
    parentId?: string;
    appStoreId?: string;
    outDir: string;
  }) => Promise<{ outDir: string; aasa: unknown; bundleId: string; clipId: string }>;
};

const token = 'abcdefghijklmnopqrstuvwx-012345_';

describe('Listen Together App Clip static bridge', () => {
  it('parses valid public HTTPS server paths and rejects local or malformed targets', () => {
    expect(bridgeModule.parseBridgePath('/')).toEqual({ kind: 'home' });
    expect(bridgeModule.parseBridgePath(`/s/Music.Example.com:443/${token}/`)).toEqual({
      kind: 'invite',
      authority: 'music.example.com',
      origin: 'https://music.example.com',
      token,
      url: `https://music.example.com/jam/${token}`,
    });
    expect(bridgeModule.parseBridgePath(`/s/music.example.com%3A8443/${token}`)).toEqual({
      kind: 'invite',
      authority: 'music.example.com:8443',
      origin: 'https://music.example.com:8443',
      token,
      url: `https://music.example.com:8443/jam/${token}`,
    });
    expect(bridgeModule.parseBridgePath(`/s/music.xn--p1ai/${token}`)).toEqual({
      kind: 'invite',
      authority: 'music.xn--p1ai',
      origin: 'https://music.xn--p1ai',
      token,
      url: `https://music.xn--p1ai/jam/${token}`,
    });

    for (const valid of ['music.example.com', 'A.CO', 'example.xn--p1ai', 'MUSIC.XN--P1AI', 'music.xn--fiqs8s']) {
      expect(bridgeModule.isPublicHostname(valid), valid).toBe(true);
    }

    for (const badHost of [
      '',
      'localhost',
      '127.0.0.1',
      '127.0.0.0x1',
      '192.168.1.0x1',
      '169.254.169.0xfe',
      '0x7f.0.0.1',
      '0x7f.0.0.0x1',
      '0177.0.0.1',
      '0177.0.0.0x1',
      '127.0.0.01',
      '127.0x1',
      '0x7f000001',
      'example.a',
      'example.1a',
      'example.a1',
      'example.xn--',
      'example.xn--a-b',
      'example.com.',
      'nas.local',
      'music.internal',
      'music.home.arpa',
    ]) {
      expect(bridgeModule.isPublicHostname(badHost), badHost).toBe(false);
    }

    for (const bad of [
      '/other',
      `/jam/${token}`,
      `/s/localhost/${token}`,
      `/s/127.0.0.1/${token}`,
      `/s/127.0.0.0x1/${token}`,
      `/s/192.168.1.50/${token}`,
      `/s/192.168.1.0x1/${token}`,
      `/s/169.254.169.0xfe/${token}`,
      `/s/0x7f.0.0.1/${token}`,
      `/s/0177.0.0.1/${token}`,
      `/s/0177.0.0.0x1/${token}`,
      `/s/127.0x1/${token}`,
      `/s/[::1]/${token}`,
      `/s/nas.local/${token}`,
      `/s/music.internal/${token}`,
      `/s/music.lan/${token}`,
      `/s/music.home.arpa/${token}`,
      `/s/singlelabel/${token}`,
      `/s/music.example.com:0/${token}`,
      `/s/music.example.com:0443/${token}`,
      `/s/music.example.com:70000/${token}`,
      `/s/user@music.example.com/${token}`,
      `/s/music.example.com/${token}/extra`,
      `/s/music.example.com/${token}//`,
      `/s/music.example.com/${token.slice(0, -1)}`,
    ]) {
      expect(bridgeModule.parseBridgePath(bad), bad).toEqual({ kind: 'invalid' });
    }
  });

  it('builds the static site with AASA, non-duplicated HSTS headers, redirects and invite-only Safari banner', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'squirmy-bridge-'));
    try {
      await expect(buildModule.buildBridgeSite({ parentId: 'bad', outDir: dir })).rejects.toThrow(/SQUIRMY_IOS_APP_CLIP_PARENT_ID/);
      await expect(
        buildModule.buildBridgeSite({ parentId: 'ABCDE12345.com.isaacthoman.squirmy', appStoreId: 'abc', outDir: dir }),
      ).rejects.toThrow(/SQUIRMY_IOS_APP_STORE_ID/);

      await buildModule.buildBridgeSite({
        parentId: 'ABCDE12345.com.isaacthoman.squirmy',
        appStoreId: '1234567890',
        outDir: dir,
      });

      const aasa = JSON.parse(await readFile(path.join(dir, '.well-known', 'apple-app-site-association'), 'utf8'));
      expect(aasa).toEqual({
        appclips: { apps: ['ABCDE12345.com.isaacthoman.squirmy.Clip'] },
        applinks: {
          details: [
            { appIDs: ['ABCDE12345.com.isaacthoman.squirmy'], components: [{ '/': '/s/*/*' }] },
          ],
        },
      });

      const rootHtml = await readFile(path.join(dir, 'index.html'), 'utf8');
      expect(rootHtml).not.toContain('apple-itunes-app');

      const inviteHtmlWithBanner = await readFile(path.join(dir, 'invite.html'), 'utf8');
      expect(inviteHtmlWithBanner).toContain(
        '<meta name="apple-itunes-app" content="app-id=1234567890, app-clip-bundle-id=com.isaacthoman.squirmy.Clip, app-clip-display=card">',
      );
      expect(await readFile(path.join(dir, '_redirects'), 'utf8')).toContain('/s/*  /invite.html  200');

      const headers = await readFile(path.join(dir, '_headers'), 'utf8');
      expect(headers).toContain('Content-Type: application/json');
      expect(headers).toContain('Strict-Transport-Security: max-age=31536000; includeSubDomains');
      const sections = Object.fromEntries(
        headers.trim().split(/\n\n+/).map(block => {
          const [route, ...lines] = block.split('\n');
          return [route.trim(), lines.map(line => line.trim())];
        }),
      );
      expect(sections['/s/*']).toEqual(['Cache-Control: private, no-store']);
      expect(sections['/*']).toEqual(
        expect.arrayContaining([
          'Strict-Transport-Security: max-age=31536000; includeSubDomains',
          'Referrer-Policy: no-referrer',
          'X-Robots-Tag: noindex, nofollow',
          'X-Content-Type-Options: nosniff',
        ]),
      );
      expect(sections['/*'].some(line => line.startsWith('Content-Security-Policy:'))).toBe(true);

      await buildModule.buildBridgeSite({
        parentId: 'ABCDE12345.com.isaacthoman.squirmy',
        outDir: dir,
      });
      const rootHtmlWithoutBanner = await readFile(path.join(dir, 'index.html'), 'utf8');
      const inviteHtmlWithoutBanner = await readFile(path.join(dir, 'invite.html'), 'utf8');
      expect(rootHtmlWithoutBanner).not.toContain('apple-itunes-app');
      expect(inviteHtmlWithoutBanner).not.toContain('apple-itunes-app');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
