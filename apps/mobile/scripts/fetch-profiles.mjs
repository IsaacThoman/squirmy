// Downloads provisioning profiles from App Store Connect by UUID into Xcode's profile folder.
// upload-testflight.sh uses it when Xcode's automatic signing names a profile it never saved.
// The key comes from the environment and is never printed; neither are the profiles' devices.
//
//   APP_STORE_CONNECT_API_KEY_PATH=… APP_STORE_CONNECT_API_KEY_ID=… APP_STORE_CONNECT_API_ISSUER_ID=… \
//     node fetch-profiles.mjs <output folder> <uuid>…
import { createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [folder, ...uuids] = process.argv.slice(2);
const { APP_STORE_CONNECT_API_KEY_PATH: keyPath, APP_STORE_CONNECT_API_KEY_ID: keyId, APP_STORE_CONNECT_API_ISSUER_ID: issuer } = process.env;
if (!folder || !uuids.length || !keyPath || !keyId || !issuer) {
  console.error('Usage: fetch-profiles.mjs <output folder> <uuid>…, with the App Store Connect key in the environment.');
  process.exit(2);
}

const base64url = (data) => Buffer.from(data).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const unsigned = `${base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))}.${base64url(JSON.stringify({ iss: issuer, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' }))}`;
const signature = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(readFileSync(keyPath)), dsaEncoding: 'ieee-p1363' });
const token = `${unsigned}.${base64url(signature)}`;

const wanted = new Set(uuids.map((uuid) => uuid.toLowerCase()));
const found = new Map();
const related = [];
let url = 'https://api.appstoreconnect.apple.com/v1/profiles?limit=200&fields[profiles]=name,uuid,platform,profileType,profileState,profileContent';
while (url) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) {
    console.error(`App Store Connect answered ${response.status} when listing profiles.`);
    process.exit(1);
  }
  const page = await response.json();
  for (const { attributes: profile } of page.data) {
    const uuid = profile.uuid.toLowerCase();
    if (wanted.has(uuid)) found.set(uuid, profile);
    else if (/watch/i.test(profile.name)) related.push(profile);
  }
  url = page.links?.next;
}

const describe = (profile) => `${profile.uuid}: ${profile.name} (${profile.platform}, ${profile.profileType}, ${profile.profileState})`;
mkdirSync(folder, { recursive: true });
for (const uuid of wanted) {
  const profile = found.get(uuid);
  if (!profile) {
    console.log(`Profile ${uuid} is not on App Store Connect.`);
    continue;
  }
  writeFileSync(path.join(folder, `${profile.uuid}.mobileprovision`), Buffer.from(profile.profileContent, 'base64'));
  console.log(`Saved ${describe(profile)}`);
}
if (related.length) console.log(`Other watch profiles on App Store Connect:\n${related.map((profile) => `  ${describe(profile)}`).join('\n')}`);
process.exit(found.size === wanted.size ? 0 : 1);
