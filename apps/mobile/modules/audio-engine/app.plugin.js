const { AndroidConfig, withAndroidManifest, withInfoPlist } = require('expo/config-plugins');

const serviceName = 'com.squirmy.audio.SquirmyMediaService';
const carMetadata = 'com.google.android.gms.car.application';
const permissions = ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK', 'WAKE_LOCK', 'POST_NOTIFICATIONS'];

module.exports = config => withAndroidManifest(withInfoPlist(config, mod => {
  const plist = mod.modResults;
  plist.AVInitialRouteSharingPolicy = 'LongFormAudio';
  const modes = plist.UIBackgroundModes ?? [];
  if (!modes.includes('audio')) plist.UIBackgroundModes = [...modes, 'audio'];
  return mod;
}), mod => {
  const { manifest } = mod.modResults;
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
  // The Connect screen accepts HTTP addresses for self-hosted servers on the local network.
  app.$['android:usesCleartextTraffic'] ??= 'true';

  manifest['uses-permission'] ??= [];
  for (const permission of permissions) {
    const name = 'android.permission.' + permission;
    if (!manifest['uses-permission'].some(entry => entry.$['android:name'] === name)) {
      manifest['uses-permission'].push({ $: { 'android:name': name } });
    }
  }

  app.service = (app.service ?? []).filter(service => service.$['android:name'] !== serviceName);
  app.service.push({
    $: {
      'android:name': serviceName,
      'android:exported': 'true',
      'android:foregroundServiceType': 'mediaPlayback',
    },
    'intent-filter': [{
      action: [
        'androidx.media3.session.MediaLibraryService',
        'androidx.media3.session.MediaSessionService',
        'android.media.browse.MediaBrowserService',
      ].map(name => ({ $: { 'android:name': name } })),
    }],
  });

  const receiver = 'androidx.media3.session.MediaButtonReceiver';
  app.receiver = (app.receiver ?? []).filter(entry => entry.$['android:name'] !== receiver);
  app.receiver.push({
    $: { 'android:name': receiver, 'android:exported': 'true' },
    'intent-filter': [{ action: [{ $: { 'android:name': 'android.intent.action.MEDIA_BUTTON' } }] }],
  });

  app['meta-data'] = (app['meta-data'] ?? []).filter(entry => entry.$['android:name'] !== carMetadata);
  app['meta-data'].push({
    $: { 'android:name': carMetadata, 'android:resource': '@xml/squirmy_automotive_app_desc' },
  });
  return mod;
});
