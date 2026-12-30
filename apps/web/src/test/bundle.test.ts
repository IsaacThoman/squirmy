import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, win32 } from 'node:path'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'
import { findChunkCycles, shellAssetPath } from '../../vite.config'

const webRoot = resolve(import.meta.dirname, '../..')

describe('findChunkCycles', () => {
  it('returns no cycles for an acyclic chunk graph', () => {
    const graph = new Map<string, readonly string[]>([
      ['index.js', ['react.js', 'app.js']],
      ['app.js', ['react.js', 'ui.js']],
      ['ui.js', ['react.js']],
      ['react.js', []],
    ])
    expect(findChunkCycles(graph)).toEqual([])
  })

  it('detects direct, multi-chunk, and self cycles', () => {
    const graph = new Map<string, readonly string[]>([
      ['app.js', ['shell.js']],
      ['shell.js', ['HomeView.js']],
      ['HomeView.js', ['app.js']],
      ['external.js', ['external-adapters.js']],
      ['external-adapters.js', ['external.js']],
      ['self.js', ['self.js']],
      ['leaf.js', []],
    ])
    expect(findChunkCycles(graph)).toEqual([
      ['HomeView.js', 'app.js', 'shell.js'],
      ['external-adapters.js', 'external.js'],
      ['self.js'],
    ])
  })
})

describe('production bundle', () => {
  it('matches Windows disk paths to bundle filenames and worker URLs', () => {
    expect(shellAssetPath(win32.join('assets', 'downloads.js'))).toBe('assets/downloads.js')
    expect(shellAssetPath(win32.join('C:/checkout', 'src', 'pages', 'downloads.tsx'))).toMatch(/\/src\/pages\/downloads\.tsx$/)
  })

  it('emits an acyclic chunk graph, keeps lazy chunks out of boot/public routes, and splits MilkDrop presets', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'squirmy-web-'))
    const previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    let result: Awaited<ReturnType<typeof build>>
    let shellPaths: string[]
    try {
      result = await build({
        root: webRoot,
        mode: 'production',
        logLevel: 'silent',
        build: { outDir },
      })
      const worker = readFileSync(join(outDir, 'sw.js'), 'utf8')
      shellPaths = JSON.parse(/^const SHELL_PATHS = (.+)$/m.exec(worker)![1]!)
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
      rmSync(outDir, { recursive: true, force: true })
    }
    const outputs = Array.isArray(result)
      ? result.flatMap(entry => entry.output)
      : 'output' in result
        ? result.output
        : []
    const chunks = outputs.filter(item => item.type === 'chunk')
    const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]))

    const importsByChunk = new Map(chunks.map(chunk => [chunk.fileName, chunk.imports]))
    expect(findChunkCycles(importsByChunk)).toEqual([])

    const collectStatic = (startFile: string) => {
      const visited = new Set<string>()
      const walk = (file: string) => {
        if (visited.has(file)) return
        visited.add(file)
        for (const dep of byFile.get(file)?.imports ?? []) walk(dep)
      }
      walk(startFile)
      return [...visited]
    }

    const collectStaticCss = (files: readonly string[]) => {
      const css = new Set<string>()
      for (const file of files) {
        const chunk = byFile.get(file)
        for (const sheet of chunk?.viteMetadata?.importedCss ?? []) css.add(sheet)
      }
      return [...css]
    }

    const entry = chunks.find(chunk => chunk.isEntry)
    const signedIn = chunks.find(chunk => chunk.facadeModuleId?.endsWith('/src/SignedInApp.tsx'))
    const share = chunks.find(chunk => chunk.facadeModuleId?.endsWith('/src/pages/share.tsx'))
    const jam = chunks.find(chunk => chunk.facadeModuleId?.endsWith('/src/pages/jam.tsx'))
    const milkdrop = chunks.find(chunk => chunk.facadeModuleId?.endsWith('/src/components/player/visualizers/milkdrop.ts'))
    expect(entry).toBeDefined()
    expect(signedIn).toBeDefined()
    expect(share).toBeDefined()
    expect(jam).toBeDefined()
    expect(milkdrop).toBeDefined()

    const entryFiles = collectStatic(entry!.fileName)
    const signedInFiles = collectStatic(signedIn!.fileName)
    const shareFiles = collectStatic(share!.fileName)
    const jamFiles = collectStatic(jam!.fileName)
    const milkdropFiles = collectStatic(milkdrop!.fileName)

    const bootFiles = [...entryFiles, ...signedInFiles]
    expect(shellPaths).toEqual(expect.arrayContaining(['/squirmy-mark-64.png', '/squirmy-mark.png']))
    expect(bootFiles.filter(file => !shellPaths.includes('/' + file))).toEqual([])
    // These work without the server, even on a first visit.
    for (const id of [
      '/src/lib/service-worker.ts', '/src/pages/account.tsx', '/src/pages/downloads.tsx', '/src/pages/settings.tsx',
      '/src/pages/music/album.tsx', '/src/pages/music/artist.tsx', '/src/pages/music/genre.tsx', '/src/pages/music/library.tsx',
      '/src/pages/music/mix.tsx', '/src/pages/music/playlist.tsx', '/src/pages/music/search.tsx', '/src/pages/music/wantlist.tsx',
      '/src/components/layout/PlaylistTools.tsx', '/src/components/player/NowPlaying.tsx',
    ]) {
      const route = chunks.find(chunk => chunk.facadeModuleId?.endsWith(id))
      expect(route).toBeDefined()
      const files = collectStatic(route!.fileName)
      const required = [...files, ...collectStaticCss(files)].map(file => '/' + file)
      expect(required.filter(path => !shellPaths.includes(path))).toEqual([])
    }
    expect(shellPaths.filter(path => /^\/assets\/(?:autoeq|admin|imports|uploads|jam|milkdrop|butterchurn|p\d{3})/i.test(path))).toEqual([])
    const leaked = bootFiles.filter(file => /^assets\/(?:autoeq|admin|settings|schemas|external-adapters|milkdrop|butterchurnExtraImages)/i.test(file))
    expect(leaked).toEqual([])

    // Entry (index.html) must stay lean: lib/desktop.ts must not pull app/ui/shell/core into entry.
    expect(entryFiles.filter(file => /^assets\/(?:app|ui|shell|core|schemas)-/i.test(file))).toEqual([])
    const entryJsBytes = entryFiles.reduce((sum, file) => sum + (byFile.get(file)?.code.length ?? 0), 0)
    expect(entryJsBytes).toBeLessThan(300 * 1024)

    // Public Share (/s/:token) must not pull signed-in app/ui/shell/schemas/lazy chunks.
    expect(shareFiles.filter(file => /^assets\/(?:app|ui|shell|schemas|external-adapters|admin|settings|autoeq|milkdrop)-/i.test(file))).toEqual([])

    // Public Jam (/jam/:id) must not pull Zod schemas or SignedInApp-only shell in production.
    expect(jamFiles.filter(file => /^assets\/(?:schemas|shell|external-adapters|admin|settings|autoeq|milkdrop)-/i.test(file))).toEqual([])

    // SignedInApp stage-3 static dependencies stay coalesced within one HTTP/1.1 6-connection wave.
    const entrySet = new Set(entryFiles)
    const entryCssSet = new Set(collectStaticCss(entryFiles))
    const stage3Js = signedInFiles.filter(file => !entrySet.has(file))
    const stage3Css = collectStaticCss(signedInFiles).filter(file => !entryCssSet.has(file))
    expect(stage3Js.length + stage3Css.length).toBeLessThanOrEqual(6)

    // MilkDrop runtime stays split: 100 separate lazy preset chunks and lazy extra textures.
    const presetChunks = chunks.filter(chunk => chunk.facadeModuleId?.includes('/packages/visualizers/milkdrop/presets/'))
    expect(presetChunks).toHaveLength(100)
    expect(milkdropFiles.filter(file => /butterchurnExtraImages|\/p\d{3}-/i.test(file))).toEqual([])
    expect(milkdrop!.code.length).toBeLessThan(260 * 1024)
  })
})
