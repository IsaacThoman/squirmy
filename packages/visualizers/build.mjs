// Run after changing the shared .frag. Native builds use the checked-in results so that
// developers building the app need neither glslang nor SPIRV-Cross on their machines.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('.', import.meta.url))
const native = join(dir, '../../apps/mobile/modules/audio-engine')
const assets = join(native, 'android/src/main/assets')
const frag = join(dir, 'visualizer.frag')
const temp = mkdtempSync(join(tmpdir(), 'squirmy-shaders-'))
const source = readFileSync(frag, 'utf8')
const banner = '// Generated from packages/visualizers/visualizer.frag by build.mjs.\n'
try {
  const cross = join(temp, 'metal.frag')
  const binary = join(temp, 'shader.spv')
  execFileSync('glslangValidator', [frag], { stdio: 'inherit' })
  writeFileSync(cross, source.replace('#version 300 es', '#version 450\n#define METAL 1'))
  execFileSync('glslangValidator', ['-V', cross, '-o', binary], { stdio: 'inherit' })
  const msl = execFileSync('spirv-cross', [binary, '--msl', '--msl-version', '20100', '--msl-decoration-binding'], { encoding: 'utf8' })
  writeFileSync(join(native, 'ios/VisualizerShader.swift'), banner + 'enum VisualizerShader {\n    static let source = #"""\n' + msl.trimEnd() + '\n"""#\n}\n')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'squirmy-visualizer.frag'), source)
} finally {
  rmSync(temp, { recursive: true })
}
