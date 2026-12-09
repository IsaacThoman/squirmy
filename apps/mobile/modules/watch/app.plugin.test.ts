import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plugin = require('./app.plugin.js') as {
  readSpec: (projectRoot: string) => { targets: Record<string, unknown> };
  embeddedTargets: (spec: unknown) => { name: string }[];
  bundleNaming: (spec: unknown, phoneBundleId: string) => { rename: (value: string) => string };
};
const spec = plugin.readSpec(fileURLToPath(new URL('../..', import.meta.url)));

describe('the watch app’s config plugin', () => {
  it('embeds the watch app and its extensions from apps/watch/project.json, not its tests', () => {
    const names = plugin.embeddedTargets(spec).map(target => target.name);
    expect(names[0]).toBe('SquirmyWatch');
    expect(names).toContain('SquirmyWatchWidgets');
    expect(names.some(name => /test/i.test(name))).toBe(false);
  });

  it('names the watch’s bundles and App Groups after the phone app’s, for each variant', () => {
    const dev = plugin.bundleNaming(spec, 'com.isaacthoman.music.dev');
    expect(dev.rename('com.isaacthoman.squirmy')).toBe('com.isaacthoman.music.dev');
    expect(dev.rename('com.isaacthoman.squirmy.watchkitapp')).toBe('com.isaacthoman.music.dev.watchkitapp');
    expect(dev.rename('com.isaacthoman.squirmy.watchkitapp.widgets')).toBe('com.isaacthoman.music.dev.watchkitapp.widgets');
    expect(dev.rename('group.com.isaacthoman.squirmy')).toBe('group.com.isaacthoman.music.dev');
    expect(dev.rename('group.com.isaacthoman.squirmy.watch')).toBe('group.com.isaacthoman.music.dev.watch');
    expect(dev.rename('com.isaacthoman.squirmyx')).toBe('com.isaacthoman.squirmyx');
    expect(dev.rename('Squirmy')).toBe('Squirmy');
  });

  it('refuses a spec it would embed wrongly', () => {
    const app = { type: 'application', platform: 'watchOS', sources: ['App'], settings: { base: {} } };
    expect(() => plugin.embeddedTargets({ targets: { A: app, B: app } })).toThrow(/exactly one/);
    expect(() => plugin.embeddedTargets({ targets: { A: { ...app, postBuildScripts: [] } } })).toThrow(/postBuildScripts/);
  });
});
