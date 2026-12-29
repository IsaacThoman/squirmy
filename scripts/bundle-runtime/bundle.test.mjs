import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  copyPostgresTree,
  copyVcRuntimeDlls,
  findManagedAdapters,
  isWindowsSystemDll,
  parsePeImports,
  removeDanglingLinks,
  settleAllOrThrow,
  verifyStagedAdapters,
  verifyWindowsPeDependencies,
} from './bundle.mjs'

test('Postgres bundle keeps required libraries and leaves out LLVM/JIT', (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), 'squirmy-bundle-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const source = path.join(temp, 'source')
  const dest = path.join(temp, 'out')
  const excluded = [
    'bin/libLLVM.dll',
    'bin/llvmjit.dll',
    'lib/libLLVM.dylib',
    'lib/libLLVM.so.17.0',
    'lib/postgresql/llvmjit.so',
    'lib/postgresql/llvmjit_types.bc',
    'lib/postgresql/bitcode/postgres/index.bc',
  ]
  const kept = [
    ...['initdb', 'postgres', 'pg_ctl', 'pg_isready', 'pg_dump', 'pg_restore', 'createdb', 'psql']
      .map((name) => `bin/${name}.exe`),
    'bin/libpq.dll',
    'lib/libpq.so.5',
    'lib/postgresql/pg_trgm.so',
    'lib/postgresql/plpgsql.so',
    'share/postgres.bki',
  ]
  for (const name of [...excluded, ...kept]) {
    const file = path.join(source, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, name)
  }
  copyPostgresTree(source, dest, { windows: true })
  for (const name of excluded) {
    assert.equal(existsSync(path.join(dest, name)), false, `${name} should be excluded`)
  }
  for (const name of kept) {
    assert.equal(existsSync(path.join(dest, name)), true, `${name} should be kept`)
  }
})

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

function fakeRepo(t) {
  const repo = mkdtempSync(path.join(tmpdir(), 'squirmy-bundle-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const pkg = (folder, name, dependencies = {}) =>
    writeJson(path.join(repo, 'adapters', folder, 'package.json'), { name, dependencies })
  pkg('kit', '@squirmy/provider-kit', { '@squirmy/contracts': '0.0.0' })
  pkg('folder', '@squirmy/adapter-folder', { '@squirmy/provider-kit': '0.0.0', 'music-metadata': '^11.0.0' })
  pkg('mock', '@squirmy/adapter-mock', { '@squirmy/provider-kit': '0.0.0' })
  pkg('unused-helper', '@squirmy/unused-helper')
  writeJson(path.join(repo, 'adapters', 'folder', 'adapter.json'), { id: 'folder', name: 'Folder', entry: 'dist/main.js' })
  return repo
}

test('only adapters with a manifest are bundled, with the packages they are built on', (t) => {
  const repo = fakeRepo(t)
  const found = findManagedAdapters(repo)
  assert.deepEqual(found.managed.map((a) => [a.id, a.folder, a.name, a.entry]), [
    ['folder', 'folder', '@squirmy/adapter-folder', 'dist/main.js'],
  ])
  // The kit comes first: it is built before the adapter that imports it. The mock has
  // no manifest and nothing managed depends on the unused helper.
  assert.deepEqual(found.packages.map((p) => p.folder), ['kit', 'folder'])

  assert.deepEqual(findManagedAdapters(path.join(repo, 'absent')), { managed: [], packages: [] })
})

test('a manifest the tray would refuse fails the bundle', (t) => {
  const repo = fakeRepo(t)
  const manifest = path.join(repo, 'adapters', 'folder', 'adapter.json')
  for (const [content, message] of [
    ['{"id": "folder"', /not valid JSON/],
    [{ id: 'Folder', entry: 'dist/main.js' }, /id must match/],
    [{ entry: 'dist/main.js' }, /id must match/],
    [{ id: 'folder' }, /entry must be a file inside/],
    [{ id: 'folder', entry: '../mock/dist/main.js' }, /entry must be a file inside/],
    [{ id: 'folder', entry: path.join(repo, 'adapters', 'folder', 'dist', 'main.js') }, /entry must be a file inside/],
  ]) {
    writeJson(manifest, content)
    assert.throws(() => findManagedAdapters(repo), message)
  }
  writeJson(manifest, { id: 'folder', entry: 'dist/main.js' })
  writeJson(path.join(repo, 'adapters', 'mock', 'adapter.json'), { id: 'folder', entry: 'dist/main.js' })
  assert.throws(() => findManagedAdapters(repo), /used twice/)
})

test('a staged adapter must have its files and resolve its dependencies', (t) => {
  const repo = fakeRepo(t)
  const adapters = findManagedAdapters(repo)
  const app = path.join(repo, 'out', 'app')
  const stage = (rel) => writeJson(path.join(app, rel), {})
  const staged = [
    'adapters/kit/package.json',
    'adapters/folder/package.json',
    'adapters/folder/adapter.json',
    'adapters/folder/dist/main.js',
    'node_modules/@squirmy/contracts/package.json',
    'node_modules/@squirmy/provider-kit/package.json',
    'node_modules/music-metadata/package.json',
  ]
  staged.forEach(stage)
  verifyStagedAdapters(app, adapters)

  for (const [missing, message] of [
    ['node_modules/music-metadata/package.json', /folder cannot resolve its dependency music-metadata/],
    ['node_modules/@squirmy/contracts/package.json', /kit cannot resolve its dependency @squirmy\/contracts/],
    ['adapters/folder/adapter.json', /missing adapter.json/],
    ['adapters/folder/dist/main.js', /missing dist\/main.js/],
  ]) {
    rmSync(path.join(app, missing))
    assert.throws(() => verifyStagedAdapters(app, adapters), message)
    stage(missing)
  }
})

test('links to pruned packages are removed and working links are kept', (t) => {
  const modules = mkdtempSync(path.join(tmpdir(), 'squirmy-bundle-'))
  t.after(() => rmSync(modules, { recursive: true, force: true }))
  writeJson(path.join(modules, 'kept', 'cli.js'), '')
  mkdirSync(path.join(modules, '.bin'))
  mkdirSync(path.join(modules, 'nested', 'node_modules', '.bin'), { recursive: true })
  try {
    symlinkSync(path.join('..', 'kept', 'cli.js'), path.join(modules, '.bin', 'kept'))
    symlinkSync(path.join('..', 'pruned', 'cli.js'), path.join(modules, '.bin', 'pruned'))
    symlinkSync(path.join('..', 'gone', 'cli.js'), path.join(modules, 'nested', 'node_modules', '.bin', 'gone'))
  } catch (err) {
    if (process.platform === 'win32') return t.skip(`cannot create links: ${err.message}`)
    throw err
  }
  assert.equal(removeDanglingLinks(modules), 2)
  assert.equal(lstatSync(path.join(modules, '.bin', 'kept')).isSymbolicLink(), true)
  assert.equal(existsSync(path.join(modules, 'kept', 'cli.js')), true)
  assert.throws(() => lstatSync(path.join(modules, '.bin', 'pruned')))
  assert.throws(() => lstatSync(path.join(modules, 'nested', 'node_modules', '.bin', 'gone')))
})

/**
 * Builds a minimal valid PE32 or PE32+ binary whose Import Directory Table lists `imports`.
 */
function buildSyntheticPe({ machine = 0x8664, pe32Plus = true, imports = [] } = {}) {
  const peOffset = 0x80
  const optionalHeaderSize = pe32Plus ? 240 : 224
  const dataDirOffset = peOffset + 24 + (pe32Plus ? 112 : 96)
  const sectionOffset = peOffset + 24 + optionalHeaderSize
  const rawDataOffset = 0x400
  const sectionVa = 0x1000

  const descTableSize = (imports.length + 1) * 20
  const nameOffsets = []
  let cursor = descTableSize
  for (const name of imports) {
    nameOffsets.push(cursor)
    cursor += Buffer.byteLength(name, 'ascii') + 1
  }
  const sectionSize = Math.max(0x200, Math.ceil(cursor / 0x200) * 0x200)
  const buf = Buffer.alloc(rawDataOffset + sectionSize)

  // DOS header
  buf[0] = 0x4d // 'M'
  buf[1] = 0x5a // 'Z'
  buf.writeUInt32LE(peOffset, 0x3c)

  // PE signature + COFF header
  buf.writeUInt32LE(0x00004550, peOffset)
  buf.writeUInt16LE(machine, peOffset + 4)
  buf.writeUInt16LE(1, peOffset + 6) // NumberOfSections
  buf.writeUInt16LE(optionalHeaderSize, peOffset + 20)

  // Optional header
  buf.writeUInt16LE(pe32Plus ? 0x20b : 0x10b, peOffset + 24)
  buf.writeUInt32LE(16, dataDirOffset - 4) // NumberOfRvaAndSizes
  if (imports.length > 0) {
    buf.writeUInt32LE(sectionVa, dataDirOffset + 8) // Import Table RVA
    buf.writeUInt32LE(descTableSize, dataDirOffset + 12) // Import Table Size
  }

  // Single .rdata section header
  buf.write('.rdata', sectionOffset, 'ascii')
  buf.writeUInt32LE(cursor, sectionOffset + 8) // VirtualSize
  buf.writeUInt32LE(sectionVa, sectionOffset + 12) // VirtualAddress
  buf.writeUInt32LE(sectionSize, sectionOffset + 16) // SizeOfRawData
  buf.writeUInt32LE(rawDataOffset, sectionOffset + 20) // PointerToRawData

  // Import descriptors + ASCII DLL names
  for (let i = 0; i < imports.length; i += 1) {
    const desc = rawDataOffset + i * 20
    const nameRva = sectionVa + nameOffsets[i]
    buf.writeUInt32LE(nameRva, desc + 12)
    buf.writeUInt32LE(sectionVa, desc + 16)
    buf.write(`${imports[i]}\0`, rawDataOffset + nameOffsets[i], 'ascii')
  }

  return buf
}

test('parsePeImports reads PE32 and PE32+ import tables and rejects invalid files', () => {
  const pe64 = buildSyntheticPe({
    machine: 0x8664,
    pe32Plus: true,
    imports: ['KERNEL32.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'MSVCP140.dll', 'vcruntime140.dll'],
  })
  assert.deepEqual(parsePeImports(pe64), {
    machine: 0x8664,
    imports: ['KERNEL32.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'MSVCP140.dll'],
  })

  const peArm64 = buildSyntheticPe({
    machine: 0xaa64,
    pe32Plus: true,
    imports: ['KERNEL32.dll', 'VCRUNTIME140.dll'],
  })
  assert.deepEqual(parsePeImports(peArm64), {
    machine: 0xaa64,
    imports: ['KERNEL32.dll', 'VCRUNTIME140.dll'],
  })

  const pe32 = buildSyntheticPe({
    machine: 0x014c,
    pe32Plus: false,
    imports: ['KERNEL32.dll', 'WS2_32.dll'],
  })
  assert.deepEqual(parsePeImports(pe32), {
    machine: 0x014c,
    imports: ['KERNEL32.dll', 'WS2_32.dll'],
  })

  assert.throws(() => parsePeImports(Buffer.from('not a pe binary')), /missing MZ header/)
})

test('isWindowsSystemDll distinguishes OS DLLs from MSVC runtime and third-party DLLs', () => {
  for (const sysDll of [
    'KERNEL32.dll',
    'WS2_32.dll',
    'advapi32.dll',
    'bcrypt.dll',
    'api-ms-win-crt-runtime-l1-1-0.dll',
    'api-ms-win-core-path-l1-1-0.dll',
  ]) {
    assert.equal(isWindowsSystemDll(sysDll), true, `${sysDll} should be treated as a Windows system DLL`)
  }
  for (const nonSysDll of [
    'VCRUNTIME140.dll',
    'VCRUNTIME140_1.dll',
    'MSVCP140.dll',
    'concrt140.dll',
    'libpq.dll',
    'icuuc79.dll',
  ]) {
    assert.equal(isWindowsSystemDll(nonSysDll), false, `${nonSysDll} must not be treated as a Windows system DLL`)
  }
})

test('verifyWindowsPeDependencies catches missing MSVC runtime DLLs and passes once staged', (t) => {
  const outDir = mkdtempSync(path.join(tmpdir(), 'squirmy-pe-verify-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))

  const writePe = (relPath, imports) => {
    const full = path.join(outDir, relPath)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, buildSyntheticPe({ imports }))
  }

  writePe('bin/node.exe', ['KERNEL32.dll', 'WS2_32.dll', 'CRYPT32.dll'])
  writePe('postgres/bin/initdb.exe', ['KERNEL32.dll', 'VCRUNTIME140.dll', 'api-ms-win-crt-runtime-l1-1-0.dll'])
  writePe('postgres/bin/postgres.exe', ['KERNEL32.dll', 'VCRUNTIME140.dll', 'icuuc79.dll'])
  writePe('postgres/bin/icuuc79.dll', ['KERNEL32.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'MSVCP140.dll'])
  writePe('postgres/lib/pg_trgm.dll', ['KERNEL32.dll', 'VCRUNTIME140.dll', 'postgres.exe'])

  assert.throws(
    () => verifyWindowsPeDependencies(outDir),
    (err) => {
      assert.match(err.message, /Windows PE dependency check failed/)
      assert.match(err.message, /VCRUNTIME140\.dll/)
      assert.match(err.message, /VCRUNTIME140_1\.dll/)
      assert.match(err.message, /MSVCP140\.dll/)
      return true
    },
  )

  // Stage the MSVC runtime DLLs in lowercase to verify case-insensitive lookup.
  writePe('postgres/bin/vcruntime140.dll', ['KERNEL32.dll', 'api-ms-win-crt-runtime-l1-1-0.dll'])
  writePe('postgres/bin/vcruntime140_1.dll', ['KERNEL32.dll', 'VCRUNTIME140.dll'])
  writePe('postgres/bin/msvcp140.dll', ['KERNEL32.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll'])

  const result = verifyWindowsPeDependencies(outDir)
  assert.equal(result.checkedCount, 8)

  // Missing non-system import in runtime/bin/ should also fail verification.
  writePe('bin/node.exe', ['KERNEL32.dll', 'VCRUNTIME140.dll'])
  assert.throws(() => verifyWindowsPeDependencies(outDir), /VCRUNTIME140\.dll.*bin\/node\.exe/)
})

test('copyVcRuntimeDlls stages pinned DLLs and refuses debug_nonredist or missing files', (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), 'squirmy-vcrt-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))

  const archiveDir = path.join(temp, 'archive')
  const dstDir = path.join(temp, 'out')
  const dllDir = 'Contents/VC/Redist/MSVC/14.44.35112/x64/Microsoft.VC143.CRT'
  for (const name of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    const file = path.join(archiveDir, dllDir, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, name)
  }

  copyVcRuntimeDlls(archiveDir, dstDir, {
    dllDir,
    dlls: ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'],
  })
  for (const name of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    assert.equal(existsSync(path.join(dstDir, name)), true)
  }

  assert.throws(
    () => copyVcRuntimeDlls(archiveDir, dstDir, { dllDir: 'Contents/debug_nonredist/x64', dlls: ['vcruntime140d.dll'] }),
    /debug_nonredist/,
  )
  assert.throws(
    () => copyVcRuntimeDlls(archiveDir, dstDir, { dllDir: '../escape', dlls: ['vcruntime140.dll'] }),
    /escapes archive root/,
  )
  assert.throws(
    () => copyVcRuntimeDlls(archiveDir, dstDir, { dllDir, dlls: ['missing.dll'] }),
    /Required MSVC runtime DLL missing/,
  )
})

test('versions.json pins SHA-256 verified vcruntime packages for windows-x64 and windows-arm64', () => {
  const versions = JSON.parse(readFileSync(new URL('./versions.json', import.meta.url), 'utf8'))
  assert.ok(versions.vcruntime?.version)
  for (const target of ['windows-x64', 'windows-arm64']) {
    const spec = versions.vcruntime.targets[target]
    assert.ok(spec, `vcruntime target missing for ${target}`)
    assert.match(spec.url, /^https:\/\/download\.visualstudio\.microsoft\.com\//)
    assert.match(spec.sha256, /^[a-f0-9]{64}$/)
    assert.doesNotMatch(spec.dllDir, /debug_nonredist/i)
    assert.deepEqual(spec.dlls, ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'])
  }
})

test('settleAllOrThrow waits for all sibling tasks before throwing the first rejection', async () => {
  let slowSettled = false
  const fastFail = Promise.reject(new Error('postgres download failed'))
  const slowSibling = new Promise((resolve) => {
    setTimeout(() => {
      slowSettled = true
      resolve('done')
    }, 30)
  })
  const slowReject = new Promise((_resolve, reject) => {
    setTimeout(() => {
      reject(new Error('secondary vcruntime error'))
    }, 20)
  })

  await assert.rejects(
    () => settleAllOrThrow([fastFail, slowSibling, slowReject]),
    /postgres download failed/,
  )
  assert.equal(slowSettled, true, 'sibling task must finish before settleAllOrThrow rejects')

  assert.deepEqual(await settleAllOrThrow([Promise.resolve(1), Promise.resolve(2)]), [1, 2])
})
