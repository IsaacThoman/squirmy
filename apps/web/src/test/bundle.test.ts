import { resolve } from 'node:path'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'
import { findChunkCycles } from '../../vite.config'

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
  it('emits an acyclic chunk graph and keeps lazy chunks out of the boot shell', async () => {
    const result = await build({
      root: webRoot,
      logLevel: 'silent',
      build: { write: false },
    })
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

    const entry = chunks.find(chunk => chunk.isEntry)
    const signedIn = chunks.find(chunk => chunk.facadeModuleId?.endsWith('/src/SignedInApp.tsx'))
    expect(entry).toBeDefined()
    expect(signedIn).toBeDefined()

    const bootFiles = [...collectStatic(entry!.fileName), ...collectStatic(signedIn!.fileName)]
    const leaked = bootFiles.filter(file => /^assets\/(?:autoeq|admin|settings|schemas|external-adapters)/i.test(file))
    expect(leaked).toEqual([])
  })
})
