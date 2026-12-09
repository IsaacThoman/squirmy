import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const pluginUrl = new URL('../../../modules/audio-engine/app.plugin.js', import.meta.url);
const plugin = require(fileURLToPath(pluginUrl)) as (config: object) => {
  mods: {
    android: { manifest: (config: { modResults: unknown; modRequest: { nextMod: (config: unknown) => unknown } }) => Promise<unknown> };
  };
};

describe('audio engine Android config plugin', () => {
  it('generates one exported media library service and registers Android Auto', async () => {
    const permissions = [{ $: { 'android:name': 'android.permission.WAKE_LOCK' } }];
    const application: {
      $: Record<string, string>;
      service: { $: Record<string, string>; 'intent-filter'?: { action: { $: Record<string, string> }[] }[] }[];
      receiver?: { $: Record<string, string>; 'intent-filter': { action: { $: Record<string, string> }[] }[] }[];
      'meta-data'?: { $: Record<string, string> }[];
    } = { $: { 'android:name': '.MainApplication' }, service: [{ $: { 'android:name': '.ExistingService' } }] };
    const modResults = { manifest: { 'uses-permission': permissions, application: [application] } };
    const config = {
      modResults,
      modRequest: { nextMod: (config: unknown) => config },
    };
    const android = plugin({ name: 'Squirmy', slug: 'squirmy' }).mods.android;
    await android.manifest(config);
    await android.manifest(config);

    expect(permissions.map(permission => permission.$['android:name']).sort()).toEqual([
      'android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      'android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK',
    ]);
    expect(application.service).toHaveLength(2);
    expect(application.$['android:usesCleartextTraffic']).toBe('true');
    expect(application.service[0]?.$['android:name']).toBe('.ExistingService');
    expect(application.service[1]?.$).toEqual({
      'android:name': 'com.squirmy.audio.SquirmyMediaService',
      'android:exported': 'true',
      'android:foregroundServiceType': 'mediaPlayback',
    });
    expect(application.service[1]?.['intent-filter']?.[0]?.action.map(action => action.$['android:name'])).toEqual([
      'androidx.media3.session.MediaLibraryService', 'androidx.media3.session.MediaSessionService',
      'android.media.browse.MediaBrowserService',
    ]);
    expect(application.receiver).toEqual([{
      $: { 'android:name': 'androidx.media3.session.MediaButtonReceiver', 'android:exported': 'true' },
      'intent-filter': [{ action: [{ $: { 'android:name': 'android.intent.action.MEDIA_BUTTON' } }] }],
    }]);
    expect(application['meta-data']).toEqual([{
      $: { 'android:name': 'com.google.android.gms.car.application', 'android:resource': '@xml/squirmy_automotive_app_desc' },
    }]);
    expect(readFileSync(new URL('./android/src/main/res/xml/squirmy_automotive_app_desc.xml', pluginUrl), 'utf8'))
      .toContain('<uses name="media"/>');
  });
});
