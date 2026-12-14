import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { copyPostgresTree, findManagedAdapters, removeDanglingLinks, verifyStagedAdapters } from './bundle.mjs'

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
