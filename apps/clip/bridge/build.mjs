#!/usr/bin/env node
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PARENT_ID_PATTERN = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const APP_STORE_ID_PATTERN = /^[1-9][0-9]{0,19}$/;
const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));
const STATIC_FILES = ['bridge.js', 'bridge.css', '_headers', '_redirects', 'robots.txt'];

export async function buildBridgeSite({
  parentId = process.env.SQUIRMY_IOS_APP_CLIP_PARENT_ID ?? '',
  appStoreId = process.env.SQUIRMY_IOS_APP_STORE_ID ?? '',
  outDir = path.join(SOURCE_DIR, 'dist'),
} = {}) {
  const trimmedParent = parentId.trim();
  if (!PARENT_ID_PATTERN.test(trimmedParent)) {
    throw new Error('SQUIRMY_IOS_APP_CLIP_PARENT_ID must be a signed Apple application identifier (for example ABCDE12345.com.isaacthoman.squirmy).');
  }
  const trimmedStoreId = appStoreId.trim();
  if (trimmedStoreId && !APP_STORE_ID_PATTERN.test(trimmedStoreId)) {
    throw new Error('SQUIRMY_IOS_APP_STORE_ID must be a numeric App Store ID.');
  }

  const bundleId = trimmedParent.slice(trimmedParent.indexOf('.') + 1);
  const clipId = `${trimmedParent}.Clip`;
  const aasa = {
    appclips: { apps: [clipId] },
    applinks: {
      details: [
        { appIDs: [trimmedParent], components: [{ '/': '/s/*/*' }] },
      ],
    },
  };

  await rm(outDir, { recursive: true, force: true });
  await mkdir(path.join(outDir, '.well-known'), { recursive: true });

  const template = await readFile(path.join(SOURCE_DIR, 'index.html'), 'utf8');
  const inviteHtml = trimmedStoreId
    ? template.replace(
        '</head>',
        `  <meta name="apple-itunes-app" content="app-id=${trimmedStoreId}, app-clip-bundle-id=${bundleId}.Clip, app-clip-display=card">\n</head>`,
      )
    : template;

  await writeFile(path.join(outDir, 'index.html'), template, 'utf8');
  await writeFile(path.join(outDir, 'invite.html'), inviteHtml, 'utf8');
  await writeFile(
    path.join(outDir, '.well-known', 'apple-app-site-association'),
    `${JSON.stringify(aasa, null, 2)}\n`,
    'utf8',
  );
  await Promise.all(
    STATIC_FILES.map(file => copyFile(path.join(SOURCE_DIR, file), path.join(outDir, file))),
  );

  return { outDir, aasa, bundleId, clipId };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outFlag = process.argv.indexOf('--out');
  const outDir = outFlag !== -1 && process.argv[outFlag + 1]
    ? path.resolve(process.argv[outFlag + 1])
    : path.join(SOURCE_DIR, 'dist');
  const result = await buildBridgeSite({ outDir });
  console.log(`Built Listen Together App Clip bridge site for ${result.clipId} in ${result.outDir}`);
}
