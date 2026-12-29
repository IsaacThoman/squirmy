import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

test('isMachOFile detects thin/fat Mach-O headers and rejects Java class, swapped fat bytes, and text files', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-macho-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mh64 = path.join(dir, 'bin-mh64')
  const fat = path.join(dir, 'bin-fat')
  const fat64 = path.join(dir, 'bin-fat64')
  const swappedFat = path.join(dir, 'swapped-fat')
  const swappedFat64 = path.join(dir, 'swapped-fat64')
  const javaClass = path.join(dir, 'Main.class')
  const text = path.join(dir, 'readme.txt')
  writeFileSync(mh64, makeMachOStub(0xcffaedfe))
  writeFileSync(fat, makeMachOStub(0xcafebabe, 2))
  writeFileSync(fat64, makeMachOStub(0xcafebabf, 2))
  // Synthetic byte-swapped fat magic (be ba fe ca 02 00 00 00) is not a valid on-disk Mach-O fat file.
  writeFileSync(swappedFat, Buffer.from([0xbe, 0xba, 0xfe, 0xca, 0x02, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]))
  writeFileSync(swappedFat64, Buffer.from([0xbf, 0xba, 0xfe, 0xca, 0x02, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]))
  // Java 8 classfile: 0xcafebabe, minor=0, major=52 (0x00000034)
  writeFileSync(javaClass, makeMachOStub(0xcafebabe, 0x00000034))
  writeFileSync(text, 'plain text file')

  assert.equal(isMachOFile(mh64), true)
  assert.equal(isMachOFile(fat), true)
  assert.equal(isMachOFile(fat64), true)
  assert.equal(isMachOFile(swappedFat), false)
  assert.equal(isMachOFile(swappedFat64), false)
  assert.equal(isMachOFile(javaClass), false)
  assert.equal(isMachOFile(text), false)

  if (process.platform === 'darwin') {
    const lipoSwapped = spawnSync('/usr/bin/lipo', ['-archs', swappedFat], { encoding: 'utf8' })
    assert.notEqual(lipoSwapped.status, 0)

    const lipoReal = spawnSync('/usr/bin/lipo', ['-archs', '/usr/bin/lipo'], { encoding: 'utf8' })
    assert.equal(lipoReal.status, 0)
    assert.equal(isMachOFile('/usr/bin/lipo'), true)
    const archs = lipoReal.stdout.trim().split(/\s+/).filter(Boolean)
    if (archs.includes('x86_64')) {
      assert.deepEqual(verifyMachOArch(['/usr/bin/lipo'], 'x64'), { expectedSlice: 'x86_64', checkedCount: 1 })
    }
  }
})

test('verifyMachOArch skips inner symlinks, accepts matching/universal slices, and rejects mismatches', (t) => {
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
    symlinkSync(binA, path.join(dir, 'inner-link'))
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

test('verifyMachOArch follows explicit symlink CLI roots while still skipping inner symlinks', (t) => {
  if (process.platform === 'win32') return

  const dir = mkdtempSync(path.join(tmpdir(), 'squirmy-macho-root-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const targetDir = path.join(dir, 'real-bundle')
  mkdirSync(targetDir)
  const realBin = path.join(targetDir, 'squirmy-tray')
  writeFileSync(realBin, makeMachOStub(0xcffaedfe))
  symlinkSync(realBin, path.join(targetDir, 'inner-bin-link'))
  symlinkSync(path.join(targetDir, 'missing'), path.join(targetDir, 'inner-dangling'))

  const dirRootLink = path.join(dir, 'bundle-link')
  const fileRootLink = path.join(dir, 'bin-link')
  const brokenRootLink = path.join(dir, 'broken-root-link')
  symlinkSync(targetDir, dirRootLink)
  symlinkSync(realBin, fileRootLink)
  symlinkSync(path.join(dir, 'does-not-exist'), brokenRootLink)

  const dirResult = verifyMachOArch([dirRootLink], 'x64', () => ['x86_64'])
  assert.deepEqual(dirResult, { expectedSlice: 'x86_64', checkedCount: 1 })

  const fileResult = verifyMachOArch([fileRootLink], 'x64', () => ['x86_64'])
  assert.deepEqual(fileResult, { expectedSlice: 'x86_64', checkedCount: 1 })

  assert.throws(() => verifyMachOArch([brokenRootLink], 'x64', () => ['x86_64']), /Path does not exist/)
})
