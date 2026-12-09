import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { copyPostgresTree } from './bundle.mjs'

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
