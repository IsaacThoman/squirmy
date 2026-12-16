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

    for (const bad of [
      '/other',
      `/jam/${token}`,
      `/s/localhost/${token}`,
      `/s/127.0.0.1/${token}`,
      `/s/192.168.1.50/${token}`,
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

  it('builds the static site with AASA, headers, redirects and optional Safari banner', async () => {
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

      const htmlWithBanner = await readFile(path.join(dir, 'index.html'), 'utf8');
      expect(htmlWithBanner).toContain(
        '<meta name="apple-itunes-app" content="app-id=1234567890, app-clip-bundle-id=com.isaacthoman.squirmy.Clip, app-clip-display=card">',
      );
      expect(await readFile(path.join(dir, '_redirects'), 'utf8')).toContain('/s/*  /index.html  200');
      expect(await readFile(path.join(dir, '_headers'), 'utf8')).toContain('Content-Type: application/json');

      await buildModule.buildBridgeSite({
        parentId: 'ABCDE12345.com.isaacthoman.squirmy',
        outDir: dir,
      });
      const htmlWithoutBanner = await readFile(path.join(dir, 'index.html'), 'utf8');
      expect(htmlWithoutBanner).not.toContain('apple-itunes-app');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
