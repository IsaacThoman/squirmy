import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build, mergeConfig } from 'vite'
import { expect, it } from 'vitest'
import rendererConfig from '../vite.renderer.config.mjs'

// Forge 8 exposes only its plugin entry point. Resolve this integration test's
// renderer config relative to that entry point instead of an unexported subpath.
const require = createRequire(import.meta.url)
const pluginEntry = pathToFileURL(require.resolve('@electron-forge/plugin-vite'))
const { getConfig } = await import(new URL('./config/vite.renderer.config.js', pluginEntry).href)

it('loads built main and mini renderer assets from the desktop origin after nested-route reloads', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'squirmy-renderer-build-'))
  try {
    await writeFile(path.join(root, 'index.html'), '<div id="root"></div><script type="module" src="/entry.js"></script>')
    await writeFile(path.join(root, 'entry.js'), 'import "./style.css"; document.getElementById("root").textContent = "Squirmy"')
    await writeFile(path.join(root, 'style.css'), 'body { color: purple }')
    await writeFile(path.join(root, 'mini.html'), '<div id="root"></div><script type="module" src="/mini.js"></script>')
    await writeFile(path.join(root, 'mini.js'), 'import "./style.css"; document.getElementById("root").textContent = "Mini"')
    const config = getConfig({ root, mode: 'production', forgeConfigSelf: { name: 'main_window' } }, rendererConfig)
    const result = await build(mergeConfig(config, {
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: { write: false },
    }))
    const output = (Array.isArray(result) ? result[0] : result).output
    const html = output.find((asset) => asset.fileName === 'index.html').source.toString()
    const mini = output.find((asset) => asset.fileName === 'mini.html').source.toString()
    const assets = [...`${html}${mini}`.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1])
    expect(assets.some((asset) => asset.endsWith('.js'))).toBe(true)
    expect(assets.some((asset) => asset.endsWith('.css'))).toBe(true)
    for (const route of ['/', '/login', '/album/123', '/artist/456', '/playlist/789', '/mini.html']) {
      for (const asset of assets) {
        const url = new URL(asset, `https://desktop.squirmy.invalid${route}`)
        expect(url.pathname, `${route}: ${asset}`).toMatch(/^\/assets\//)
        expect(output.some((file) => file.fileName === url.pathname.slice(1))).toBe(true)
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
