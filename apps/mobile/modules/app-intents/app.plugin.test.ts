import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ConfigPlugin } from 'expo/config-plugins';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { BaseMods, evalModsAsync } = require('expo/config-plugins') as typeof import('expo/config-plugins');
const intents = require('./app.plugin.js') as ConfigPlugin<{ widgets: boolean; siri: boolean }>;
const carPlay = require('../carplay/app.plugin.js') as ConfigPlugin<{ enabled: boolean }>;
const watch = require('../watch/app.plugin.js') as ConfigPlugin<{ enabled: boolean; widgets: boolean }>;

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'squirmy-intents-'));
  const projectRoot = path.join(root, 'mobile');
  mkdirSync(projectRoot);
  const template = path.join(path.dirname(require.resolve('expo/package.json')), 'template.tgz');
  require('tar').x({ cwd: projectRoot, file: template, strip: 1, sync: true }, ['package/ios']);
  symlinkSync(fileURLToPath(new URL('../../../watch', import.meta.url)), path.join(root, 'watch'), 'dir');
  symlinkSync(fileURLToPath(new URL('../../assets', import.meta.url)), path.join(projectRoot, 'assets'), 'dir');
  const delegate = path.join(projectRoot, 'ios/HelloWorld/AppDelegate.swift');
  const project = path.join(projectRoot, 'ios/HelloWorld.xcodeproj/project.pbxproj');
  const read = () => readFileSync(delegate, 'utf8');
  const prebuild = async (enabled: boolean, siri: boolean, watchWidgets = false, widgets = false) => {
    // Expo runs these mods in reverse order. Keep the same registration order as app.config.js.
    let config = intents({ name: 'HelloWorld', slug: 'test', version: '1.0', ios: { bundleIdentifier: 'org.example.music' } },
      { widgets, siri: siri || enabled });
    config = carPlay(config, { enabled });
    config = watch(config, { enabled: true, widgets: watchWidgets });
    await evalModsAsync(BaseMods.withIosBaseMods(config), { projectRoot, platforms: ['ios'] });
    return readFileSync(project, 'utf8');
  };
  const putWatchFirst = () => {
    // Xcode need not keep the phone first among application targets.
    const parsed = require('xcode').project(project).parseSync();
    parsed.getFirstProject().firstProject.targets.reverse();
    writeFileSync(project, parsed.writeSync());
  };
  const assets = path.join(projectRoot, 'ios/SquirmyWidgets/Assets.xcassets');
  return { read, assets, delegate, prebuild, putWatchFirst, clean: () => rmSync(root, { recursive: true, force: true }) };
}

it('generates a single SiriKit router and upgrades the former CarPlay-only delegate in place', async () => {
  const { read, delegate, prebuild, putWatchFirst, clean } = fixture();
  try {
    const enabled = await prebuild(true, false);
    expect(read().match(/handlerFor intent: INIntent/g)).toHaveLength(1);
    expect(read()).toContain('return SquirmyMediaIntentHandler()');
    expect(enabled).toContain('SquirmyCarPlayScenes.swift in Sources');

    const old = read().replace('SquirmyMediaIntentHandler()', 'SquirmyPlayMediaIntentHandler()');
    writeFileSync(delegate, '// generated\n' + old);
    await prebuild(true, true);
    expect(read().match(/handlerFor intent: INIntent/g)).toHaveLength(1);
    expect(read()).toContain('return SquirmyMediaIntentHandler()');
    putWatchFirst();
    const disabled = await prebuild(false, true);
    expect(disabled).not.toContain('SquirmyCarPlayScenes.swift');
    expect(disabled).toContain('SquirmyWatchReactHost.swift in Sources');
    expect(read()).toContain('return SquirmyMediaIntentHandler()');

    await prebuild(false, false);
    expect(read()).not.toMatch(/import Intents|handlerFor intent/);
    expect(read()).toContain('// generated');
  } finally {
    clean();
  }
});

it('keeps both watch targets’ signing settings in sync when their App Group changes', async () => {
  const { prebuild, clean } = fixture();
  try {
    const signing = /CODE_SIGN_ENTITLEMENTS = SquirmyWatch\//g;
    expect((await prebuild(true, true, true)).match(signing)).toHaveLength(4);
    expect(await prebuild(false, true, false)).not.toMatch(signing);
    expect((await prebuild(true, true, true)).match(signing)).toHaveLength(4);
  } finally {
    clean();
  }
});

it('gives the widget extension the worm beside its accent colour', async () => {
  const { prebuild, assets, clean } = fixture();
  try {
    expect(await prebuild(false, false, false, true)).toContain('Assets.xcassets in Resources');
    // Every picture the widgets name is in the catalog, and in the file its entry names.
    const widgets = fileURLToPath(new URL('./widgets/', import.meta.url));
    const swift = readdirSync(widgets).filter(name => name.endsWith('.swift')).map(name => readFileSync(path.join(widgets, name), 'utf8')).join('\n');
    const named = [...new Set([...swift.matchAll(/"(Worm\w*)"/g)].map(match => match[1]!))];
    expect(named.length).toBeGreaterThan(0);
    for (const name of named) {
      const set = path.join(assets, `${name}.imageset`);
      const { images } = JSON.parse(readFileSync(path.join(set, 'Contents.json'), 'utf8')) as { images: { filename: string }[] };
      for (const { filename } of images) expect(existsSync(path.join(set, filename))).toBe(true);
    }
    expect(existsSync(path.join(assets, 'AccentColor.colorset/Contents.json'))).toBe(true);
    expect(existsSync(path.join(assets, 'Contents.json'))).toBe(true);
  } finally {
    clean();
  }
});
