/// <reference types="vitest/config" />
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// SQUIRMY_API_URL points the proxy at another server, e.g. a scratch one for end-to-end runs.
const api = process.env.SQUIRMY_API_URL ?? 'http://127.0.0.1:4747'

/** Serves the test tones from scripts/dev-audio.mjs at /dev-audio/, with Range so seeking works. */
function devAudio(): Plugin {
  const folder = new URL('./.dev-audio/', import.meta.url).pathname
  return {
    name: 'squirmy-dev-audio',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/dev-audio', (request, response, next) => {
        const name = decodeURIComponent((request.url ?? '').split('?')[0].slice(1))
        const type = /^[\w-]+\.(flac|mp4)$/.exec(name)?.[1]
        if (!type) return next()
        let size: number
        try {
          size = statSync(folder + name).size
        } catch {
          response.statusCode = 404
          return response.end()
        }
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
        const start = range ? Number(range[1]) : 0
        const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
        response.setHeader('Content-Type', type === 'mp4' ? 'audio/mp4' : 'audio/flac')
        response.setHeader('Accept-Ranges', 'bytes')
        response.setHeader('Content-Length', end - start + 1)
        if (range) {
          response.statusCode = 206
          response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
        }
        createReadStream(folder + name, { start, end }).pipe(response)
      })
    },
  }
}

/** Precache only the core boot shell; lazy chunks, fonts and admin/settings views cache on first fetch. */
function offlineShell(): Plugin {
  return {
    name: 'squirmy-offline-shell',
    apply: 'build',
    writeBundle: {
      order: 'post',
      handler({ dir }, bundle) {
        if (!dir) return
        const html = readFileSync(join(dir, 'index.html'), 'utf8')
        const paths = new Set<string>(['index.html', 'appearance.js', 'manifest.webmanifest', 'favicon.ico', 'apple-touch-icon.png'])
        for (const match of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) paths.add(match[1]!)

        // Include the signed-in shell's direct static imports (never dynamic/lazy chunks) so a first-visit offline reload works.
        const visited = new Set<string>()
        const walkStatic = (fileName: string) => {
          if (visited.has(fileName)) return
          visited.add(fileName)
          const item = bundle[fileName]
          if (!item) return
          paths.add(fileName)
          if (item.type === 'chunk') {
            for (const dep of item.imports) walkStatic(dep)
            const css = (item as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata?.importedCss
            if (css) for (const file of css) paths.add(file)
          }
        }
        for (const [fileName, item] of Object.entries(bundle)) {
          if (item.type === 'chunk' && item.facadeModuleId?.endsWith('/src/SignedInApp.tsx')) {
            walkStatic(fileName)
          }
        }

        const diskFiles = readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter(file => file.isFile())
          .map(file => join(file.parentPath, file.name).slice(dir.length + 1))
        for (const file of diskFiles) {
          if (/^assets\/(?:limiter-worklet[^/]*\.js|inter-latin-wght-normal[^/]*\.woff2)$/.test(file)) {
            paths.add(file)
          }
        }

        const files = [...paths]
          .filter(file => diskFiles.includes(file) && file !== 'sw.js' && !file.endsWith('.map'))
          .filter(file => !/^assets\/(?:autoeq|admin|settings|schemas|external-adapters)/i.test(file))
          .sort()
        const worker = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8')
        const hash = createHash('sha256').update(worker)
        for (const file of files) hash.update(file).update(readFileSync(join(dir, file)))
        const revision = hash.digest('hex').slice(0, 16)
        writeFileSync(join(dir, 'sw.js'), `const BUILD_REVISION = '${revision}'
const SHELL_PATHS = ${JSON.stringify(files.map(file => '/' + file))}
${worker}`)
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devAudio(), offlineShell()],
  resolve: {
    alias: { '@': new URL('./src', import.meta.url).pathname },
  },
  build: {
    rolldownOptions: {
      output: {
        // Libraries change less often than the app, so they get chunks of their own that stay cached.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/ },
            // zod-config.ts goes with the schemas: in a chunk of its own, the app's, it would run after them.
            {
              name: 'schemas',
              includeDependenciesRecursively: false,
              test: /node_modules[\\/]zod[\\/]|packages[\\/]contracts[\\/](?!dist[\\/]runtime\.js|src[\\/]runtime\.ts)|src[\\/]zod-config\.ts$/,
            },
            {
              name: 'external-adapters',
              includeDependenciesRecursively: false,
              test: /packages[\\/]client-core[\\/](?:dist|src)[\\/]external[\\/]/,
            },
            { name: 'socket', test: /node_modules[\\/](socket\.io-client|engine\.io-client|socket\.io-parser|@socket\.io)[\\/]/ },
            { name: 'ui', test: /node_modules[\\/](radix-ui|@radix-ui|@floating-ui|@tanstack|lucide-react|clsx|class-variance-authority|tailwind-merge)[\\/]/ },
            // Group eager shared app primitives so route/dialog splits do not fragment into dozens of tiny chunks.
            {
              name: 'app',
              includeDependenciesRecursively: false,
              test: /node_modules[\\/]thumbhash[\\/]|packages[\\/]client-core[\\/](?!(?:dist|src)[\\/](?:autoeq|external)[\\/]|(?:dist|src)[\\/]api[\\/](?:client|routes)\.|(?:dist|src)[\\/]session[\\/]reducer\.)|packages[\\/]contracts[\\/](?:dist[\\/]runtime\.js|src[\\/]runtime\.ts)|apps[\\/]web[\\/]src[\\/](api[\\/](errors|queries|query-client|services|prefetch|persist|playlist-folders)|auth[\\/](session|actions|external-context|external-ids|external-url)|components[\\/]ui[\\/]|components[\\/]auth[\\/]AuthShell|components[\\/]layout[\\/](Logo|Page|FolderTarget|ErrorBoundary)|components[\\/]music[\\/](Cover|CollectionArt)|components[\\/]player[\\/](ListenTogether|pop-out)|lib[\\/](?!(appearance|density|color-themes|color|sso|passkeys|mix-recipe|file-download)\.)|player[\\/](player-context|library-context|on-demand-context|engine[\\/]engine-context)|realtime[\\/]realtime-context)/,
            },
            // Consolidate eager signed-in shell helpers into one chunk instead of ~25 tiny shared files.
            {
              name: 'shell',
              includeDependenciesRecursively: false,
              test: /apps[\\/]web[\\/]src[\\/](api[\\/]follow-pending|auth[\\/]external\.|components[\\/]music[\\/](Cards|SectionHeader|Skeletons|SearchRow|TrackRowMenu|search-row|use-artwork-pixels|use-song-menu)|components[\\/]player[\\/](PlayerStatus|use-now-playing-wheel)|lib[\\/](audio-settings|mix-recipe|page-backdrop|track-selection|use-crossfade|use-end-reached|use-list-selection|use-virtual-rows|whole-links)|pages[\\/](home|use-search-choice)|player[\\/](played|status|use-still-loading|use-track-actions))/,
            },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': api,
      '/rest': api,
      '/socket.io': { target: api, ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    testTimeout: 15_000,
  },
})
