import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { isMachOFile, normalizeExpectedSlice, verifyMachOArch } from './verify-macho-arch.mjs'

function makeMachOStub(magicBE, secondWordBE = 0) {
  const buf = Buffer.alloc(16)
  buf.writeUInt32BE(magicBE, 0)
  buf.writeUInt32BE(secondWordBE, 4)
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

test('isMachOFile detects thin/fat Mach-O headers and rejects Java class and text files', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-macho-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mh64 = path.join(dir, 'bin-mh64')
  const fat = path.join(dir, 'bin-fat')
  const javaClass = path.join(dir, 'Main.class')
  const text = path.join(dir, 'readme.txt')
  writeFileSync(mh64, makeMachOStub(0xcffaedfe))
  writeFileSync(fat, makeMachOStub(0xcafebabe, 2))
  // Java 8 classfile: 0xcafebabe, minor=0, major=52 (0x00000034)
  writeFileSync(javaClass, makeMachOStub(0xcafebabe, 0x00000034))
  writeFileSync(text, 'plain text file')

  assert.equal(isMachOFile(mh64), true)
  assert.equal(isMachOFile(fat), true)
  assert.equal(isMachOFile(javaClass), false)
  assert.equal(isMachOFile(text), false)
})

test('verifyMachOArch skips dangling symlinks, accepts matching/universal slices, and rejects mismatches', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-macho-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const binA = path.join(dir, 'a')
  const binB = path.join(dir, 'b')
  writeFileSync(binA, makeMachOStub(0xcffaedfe))
  writeFileSync(binB, makeMachOStub(0xcafebabe, 2))
  writeFileSync(path.join(dir, 'ignore.js'), 'console.log("ok")')
  writeFileSync(path.join(dir, 'Main.class'), makeMachOStub(0xcafebabe, 0x00000034))
  if (process.platform !== 'win32') {
    symlinkSync(path.join(dir, 'nonexistent-target'), path.join(dir, 'dangling-link'))
  }

  const ok = verifyMachOArch([dir], 'x64', (file) => (file === binA ? ['x86_64'] : ['x86_64', 'arm64']))
  assert.deepEqual(ok, { expectedSlice: 'x86_64', checkedCount: 2 })

  assert.throws(
    () => verifyMachOArch([dir], 'x64', (file) => (file === binA ? ['arm64'] : ['x86_64'])),
    /Mach-O architecture verification failed for x86_64/,
  )
  assert.throws(
    () => verifyMachOArch([path.join(dir, 'missing-root')], 'x64', () => ['x86_64']),
    /Path does not exist/,
  )
})
