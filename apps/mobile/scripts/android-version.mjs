import { pathToFileURL } from 'node:url';

/**
 * The number Android compares when an APK is installed over another. It comes from the release
 * version alone, so it rises with every release and rebuilding a release gives the same one.
 */
export function androidVersionCode(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  if (!match) throw new Error(`Expected a release version in major.minor.patch format, got "${version}".`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (minor > 999 || patch > 999) throw new Error(`Minor and patch must stay below 1000 for Android's version code, got ${version}.`);
  const code = major * 1_000_000 + minor * 1_000 + patch;
  // Android and Google Play accept 1 to 2100000000.
  if (code < 1 || code > 2_100_000_000) throw new Error(`${version} has no valid Android version code.`);
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(androidVersionCode(process.argv[2]));
}
