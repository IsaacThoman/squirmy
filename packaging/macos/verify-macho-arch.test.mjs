import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { isMachOFile, normalizeExpectedSlice, verifyMachOArch } from './verify-macho-arch.mjs'

function makeMachOStub(magicBE) {
  const buf = Buffer.alloc(16)
  buf.writeUInt32BE(magicBE, 0)
  return buf
}

test('normalizeExpectedSlice maps macOS arch aliases cleanly', () => {
  assert.equal(normalizeExpectedSlice('arm64'), 'arm64')
  assert.equal(normalizeExpectedSlice('aarch64'), 'arm64')
  assert.equal(normalizeExpectedSlice('x64'), 'x86_64')
  assert.equal(normalizeExpectedSlice('x86_64'), 'x86_64')
  assert.equal(normalizeExpectedSlice('amd64'), 'x86_64')
  assert.throws(() => normalizeExpectedSlice('riscv64'), /Unsupported macOS architecture/)
})

test('isMachOFile detects Mach-O and Fat headers and ignores plain text', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-macho-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mh64 = path.join(dir, 'bin-mh64')
  const fat = path.join(dir, 'bin-fat')
  const text = path.join(dir, 'readme.txt')
  writeFileSync(mh64, makeMachOStub(0xcffaedfe))
  writeFileSync(fat, makeMachOStub(0xcafebabe))
  writeFileSync(text, 'plain text file')

  assert.equal(isMachOFile(mh64), true)
  assert.equal(isMachOFile(fat), true)
  assert.equal(isMachOFile(text), false)
})

test('verifyMachOArch accepts matching and universal slices and rejects wrong architecture', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-macho-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const binA = path.join(dir, 'a')
  const binB = path.join(dir, 'b')
  writeFileSync(binA, makeMachOStub(0xcffaedfe))
  writeFileSync(binB, makeMachOStub(0xcafebabe))
  writeFileSync(path.join(dir, 'ignore.js'), 'console.log("ok")')

  const ok = verifyMachOArch([dir], 'x64', (file) => (file === binA ? ['x86_64'] : ['x86_64', 'arm64']))
  assert.deepEqual(ok, { expectedSlice: 'x86_64', checkedCount: 2 })

  assert.throws(
    () => verifyMachOArch([dir], 'x64', (file) => (file === binA ? ['arm64'] : ['x86_64'])),
    /Mach-O architecture verification failed for x86_64/,
  )
})
