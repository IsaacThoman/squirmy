/// <reference types="vitest/config" />
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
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

// Vite's bundle keys and service worker URLs use slashes, including on Windows.
export function shellAssetPath(file: string): string {
  return file.replaceAll('\\', '/')
}

/** Precache the boot shell and the pages that work offline; other lazy chunks and fonts cache on first fetch. */
function offlineShell(): Plugin {
  return {
    name: 'squirmy-offline-shell',
    apply: 'build',
    writeBundle: {
      order: 'post',
      handler({ dir }, bundle) {
        if (!dir) return
        const html = readFileSync(join(dir, 'index.html'), 'utf8')
        const paths = new Set<string>([
          'index.html', 'appearance.js', 'manifest.webmanifest', 'favicon.ico', 'apple-touch-icon.png',
          'squirmy-mark-64.png', 'squirmy-mark.png',
        ])
        for (const match of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) paths.add(match[1]!)

        // What someone can use without the server, even if they never opened it before: Downloads, the
        // core music pages (which show what was loaded earlier), Now Playing, and Login after an
        // offline sign-out. They are lazy imports, so walk their static dependencies too. Settings,
        // PlaylistTools (which pull Zod schemas), Admin, imports, uploads, wantlist, genre and mix
        // stay out of the install precache and recover via `PageFailure` when reconnected.
        const roots = [
          '/src/SignedInApp.tsx', '/src/lib/service-worker.ts', '/src/pages/account.tsx', '/src/pages/downloads.tsx',
          ...['album', 'artist', 'library', 'playlist', 'search'].map(page => `/src/pages/music/${page}.tsx`),
          '/src/components/player/NowPlaying.tsx',
        ]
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
          if (item.type !== 'chunk' || !item.facadeModuleId) continue
          const moduleId = shellAssetPath(item.facadeModuleId)
          if (roots.some(root => moduleId.endsWith(root))) walkStatic(fileName)
        }

        const diskFiles = readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter(file => file.isFile())
          .map(file => shellAssetPath(relative(dir, join(file.parentPath, file.name))))
        for (const file of diskFiles) {
          if (/^assets\/(?:limiter-worklet[^/]*\.js|inter-latin-wght-normal[^/]*\.woff2)$/.test(file)) {
            paths.add(file)
          }
        }

        const files = [...paths]
          .filter(file => diskFiles.includes(file) && file !== 'sw.js' && !file.endsWith('.map'))
          .filter(file => !/^assets\/(?:autoeq|admin|settings|external-adapters|milkdrop)/i.test(file))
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

/** Returns strongly connected components with a static import cycle (size > 1 or self-loop). */
export function findChunkCycles(importsByChunk: ReadonlyMap<string, readonly string[]>): string[][] {
  let nextIndex = 0
  const indices = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const cycles: string[][] = []

  const visit = (node: string) => {
    indices.set(node, nextIndex)
    lowlink.set(node, nextIndex)
    nextIndex += 1
    stack.push(node)
    onStack.add(node)

    for (const dep of importsByChunk.get(node) ?? []) {
      if (!importsByChunk.has(dep)) continue
      if (!indices.has(dep)) {
        visit(dep)
        lowlink.set(node, Math.min(lowlink.get(node)!, lowlink.get(dep)!))
      } else if (onStack.has(dep)) {
        lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(dep)!))
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component: string[] = []
      while (true) {
        const member = stack.pop()!
        onStack.delete(member)
        component.push(member)
        if (member === node) break
      }
      if (component.length > 1 || (importsByChunk.get(node)?.includes(node) ?? false)) {
        cycles.push(component.sort())
      }
    }
  }

  for (const chunk of importsByChunk.keys()) {
    if (!indices.has(chunk)) visit(chunk)
  }
  return cycles
}

/** Manual chunk groups with includeDependenciesRecursively: false can introduce circular ESM chunk imports,
 *  which evaluate modules before their dependencies initialize (e.g. cn's twMerge binding). Fail the build if any occur. */
function noCircularChunks(): Plugin {
  return {
    name: 'squirmy-no-circular-chunks',
    apply: 'build',
    generateBundle(_options, bundle) {
      const importsByChunk = new Map<string, readonly string[]>()
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') importsByChunk.set(fileName, item.imports)
      }
      const cycles = findChunkCycles(importsByChunk)
      if (cycles.length > 0) {
        const detail = cycles.map(cycle => cycle.join(' <-> ')).join('; ')
        throw new Error(`Circular static chunk imports detected: ${detail}`)
      }
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'test' ? [] : [tailwindcss()]), devAudio(), noCircularChunks(), offlineShell()],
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
            // Boot-only theme, density and desktop bridge helpers: must stay separate from app/ui so
            // index.html and public routes (/s/:token, /jam/:id) do not pull signed-in code on entry.
            {
              name: 'boot',
              includeDependenciesRecursively: false,
              test: /apps[\\/]web[\\/]src[\\/]lib[\\/](?:appearance|density|desktop|color-themes|color)\.ts$/,
            },
            // zod-config.ts goes with the schemas: in a chunk of its own, the app's, it would run after them.
            {
              name: 'schemas',
              includeDependenciesRecursively: false,
              test: /node_modules[\\/]zod[\\/]|packages[\\/]contracts[\\/](?!dist[\\/]runtime\.js|src[\\/]runtime\.ts)|src[\\/]zod-config\.ts$/,
            },
            {
              name: 'external-adapters',
              includeDependenciesRecursively: false,
              test: /packages[\\/]client-core[\\/](?:dist|src)[\\/]external[\\/]|node_modules[\\/]@noble[\\/]hashes[\\/]/,
            },
            // Lightweight shared runtime & UI primitives needed by public share links (/s/:token) as well as
            // signed-in views. Kept strictly below `ui` and `app` in the chunk DAG so public routes stay lean.
            {
              name: 'core',
              includeDependenciesRecursively: false,
              test: /node_modules[\\/](?:@tanstack[\\/](?:react-query|query-core)|clsx|class-variance-authority|tailwind-merge|@floating-ui|thumbhash|lucide-react[\\/]dist[\\/]esm[\\/](?:shared[\\/]|(?:createLucideIcon|Icon|context)\.mjs$|icons[\\/](?:cloud-off|eighth-note|link-2-off|pause|play|rotate-cw|triangle-exclamation-point)\.mjs$)|@radix-ui[\\/](?:react-tooltip|react-popper|react-slot|react-compose-refs|react-primitive|primitive|react-context|react-presence|react-dismissable-layer|react-focus-scope|react-portal|react-visually-hidden|react-use-[^\\/]+|react-id|react-arrow|number|rect)[\\/])|packages[\\/]contracts[\\/](?:dist[\\/]runtime\.js|src[\\/]runtime\.ts)|packages[\\/]client-core[\\/](?:dist|src)[\\/](?:api[\\/]unvalidated|format|timers|detail-wait|played|home|streaming|artwork)\.(?:js|ts)$|apps[\\/]web[\\/]src[\\/](?:api[\\/](?:errors|follow-pending|queries|query-client|services)|auth[\\/](?:session|external-context)|components[\\/]layout[\\/](?:Logo|ErrorBoundary)|components[\\/]music[\\/](?:Cover|use-crossfade)|components[\\/]ui[\\/](?:button|icon-button|tooltip|tooltip-signal|feedback|input|query-state)|lib[\\/](?:artwork|catalog|codecs|document-title|format|lazy|use-debounced|utils)|player[\\/](?:played|engine[\\/]audio-session))\.(?:ts|tsx)$/,
            },
            // Heavy interactive Radix widgets, virtualizers and app icons used by signed-in and Jam views, not /s/:token.
            {
              name: 'ui',
              test: /node_modules[\\/](?:radix-ui|@radix-ui|@tanstack|lucide-react|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-callback-ref|use-sidecar|get-nonce|aria-hidden|detect-node-es)[\\/]/,
            },
            // Shared app runtime & components used by both public Jam (/jam/:id) and SignedInApp.
            // Kept strictly below `shell` in the chunk DAG so /jam/:id never downloads SignedInApp-only
            // session/engine/home/offline code, while avoiding tiny chunk fragmentation.
            {
              name: 'app',
              includeDependenciesRecursively: false,
              test: /packages[\\/]client-core[\\/](?!(?:dist|src)[\\/](?:autoeq|external)[\\/]|(?:dist|src)[\\/]guest-code\.|(?:dist|src)[\\/]api[\\/](?:client|routes)\.|(?:dist|src)[\\/]session[\\/](?:reducer|scope|client|local|queue-ops|undo|validate)\.|(?:dist|src)[\\/](?:index|abr|equalizer|hearts|socket|transition)\.)|apps[\\/]web[\\/]src[\\/](?:desktop[\\/]context|api[\\/](?:prefetch|patch|use-search)|auth[\\/](?:external-ids|external-url)|offline[\\/](?:context|OfflinePage|DownloadedBadge|use-download-menu)|components[\\/]ui[\\/]|components[\\/]layout[\\/](?:Page|scroll-context)|components[\\/]music[\\/](?:CollectionArt|library-save-entry|TrackRowMenu|ArtworkCanvas|ArtworkBackdrop|backdrop\.css|PrefetchLink|Equalizer|LibrarySave|selection|track-menu|SelectionBar|use-list-selection|use-artwork-pixels|album-menu|result-menus|Cards|use-end-reached|ArtistLinks|use-virtual-rows|search-row|SearchRow)|components[\\/]player[\\/](?:ListenTogether|listen-together|use-guest-code|mute|progress|Transport|PlayerStatus|SleepTimer|playback-speed|use-song-menu|SongMenu)|lib[\\/](?!(?:appearance|density|desktop|color-themes|color|sso|passkeys|file-download|fuzzy|recent-searches|use-after-paint)\.)|player[\\/](?:player-context|library-context|on-demand-context|use-still-loading|queue-items|status|visualizer-audio|shortcuts|use-dropped-music|visualizer|use-track-actions|use-play-collections|use-album-menu|use-playlist-menu|engine[\\/]engine-context)|realtime[\\/]realtime-context)/,
            },
            // SignedInApp-only shared modules (not used by /s/:token or /jam/:id): coalesced into a single
            // chunk alongside socket.io so SignedInApp stage 3 fits inside 1 HTTP/1.1 6-connection wave.
            {
              name: 'shell',
              includeDependenciesRecursively: false,
              test: /node_modules[\\/](?:socket\.io-client|engine\.io-client|engine\.io-parser|socket\.io-parser|@socket\.io)[\\/]|packages[\\/]client-core[\\/](?:dist|src)[\\/](?:session[\\/](?:client|local|queue-ops|undo|validate)|abr|equalizer|hearts|socket|transition)\.(?:js|ts)$|apps[\\/]web[\\/]src[\\/](?:components[\\/]desktop[\\/]DesktopServerIdentity|api[\\/](?:persist|playlist-folders)|auth[\\/](?:actions|external\.ts$|ExternalSessionProvider)|components[\\/]auth[\\/]AuthShell|components[\\/]layout[\\/](?:FolderTarget|scroll-memory|page-backdrop)|components[\\/]music[\\/](?:TrackList|mix-menu|Rail|CollectionFrame|Skeletons|SectionHeader|TrackSelectionBar|track-selection|whole-links)|components[\\/]player[\\/](?:pop-out|Devices|use-now-playing-wheel)|components[\\/]views[\\/]HomeView|pages[\\/](?:home|use-search-choice)|lib[\\/](?:fuzzy|recent-searches|use-after-paint)|player[\\/](?:audio-settings|use-mix-menu|engine[\\/](?:equalizer|limiter-worklet|output|crossfade-engine)))/,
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
}))
