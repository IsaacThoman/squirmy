#!/usr/bin/env node
// Verifies that every Mach-O binary under one or more file/directory paths
// contains the expected macOS architecture slice (arm64 or x86_64).
//
// Usage:
//   node packaging/macos/verify-macho-arch.mjs --arch <arm64|x64|x86_64> <path> [more ...]

import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const MACHO_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xcefaedfe, // MH_CIGAM
  0xfeedfacf, // MH_MAGIC_64
  0xcffaedfe, // MH_CIGAM_64
  0xcafebabe, // FAT_MAGIC
  0xbebafeca, // FAT_CIGAM
  0xcafebabf, // FAT_MAGIC_64
  0xbfbafeca, // FAT_CIGAM_64
])

export function normalizeExpectedSlice(arch) {
  switch (arch) {
    case 'arm64':
    case 'aarch64':
      return 'arm64'
    case 'x64':
    case 'x86_64':
    case 'amd64':
      return 'x86_64'
    default:
      throw new Error(`Unsupported macOS architecture "${arch}" (expected arm64 or x64).`)
  }
}

export function isMachOFile(filePath) {
  let fd
  try {
    fd = openSync(filePath, 'r')
    const buf = Buffer.allocUnsafe(4)
    const bytesRead = readSync(fd, buf, 0, 4, 0)
    if (bytesRead < 4) return false
    return MACHO_MAGICS.has(buf.readUInt32BE(0))
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function collectMachOFiles(targetPath, out) {
  if (!existsSync(targetPath)) {
    throw new Error(`Path does not exist: ${targetPath}`)
  }
  const stat = lstatSync(targetPath)
  if (stat.isSymbolicLink()) return
  if (stat.isFile()) {
    if (isMachOFile(targetPath)) out.push(targetPath)
    return
  }
  if (stat.isDirectory()) {
    for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
      collectMachOFiles(path.join(targetPath, entry.name), out)
    }
  }
}

export function verifyMachOArch(paths, arch, readArchs = (filePath) =>
  execFileSync('lipo', ['-archs', filePath], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean)) {
  const expectedSlice = normalizeExpectedSlice(arch)
  const files = []
  for (const targetPath of paths) {
    collectMachOFiles(path.resolve(targetPath), files)
  }
  if (files.length === 0) {
    throw new Error(`No Mach-O binaries found under: ${paths.join(', ')}`)
  }

  const mismatched = []
  for (const file of files) {
    const slices = readArchs(file)
    if (!slices.includes(expectedSlice)) {
      mismatched.push({ file, slices })
    }
  }

  if (mismatched.length > 0) {
    const details = mismatched
      .slice(0, 10)
      .map(({ file, slices }) => `  - ${file}: found [${slices.join(', ')}], expected ${expectedSlice}`)
      .join('\n')
    const extra = mismatched.length > 10 ? `\n  ... (+${mismatched.length - 10} more)` : ''
    throw new Error(`Mach-O architecture verification failed for ${expectedSlice}:\n${details}${extra}`)
  }

  return { expectedSlice, checkedCount: files.length }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: {
      arch: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  })
  if (!values.arch || positionals.length === 0) {
    console.error('Usage: node packaging/macos/verify-macho-arch.mjs --arch <arm64|x64> <path> [more ...]')
    process.exit(1)
  }
  const { expectedSlice, checkedCount } = verifyMachOArch(positionals, values.arch)
  console.log(`Verified ${checkedCount} Mach-O binaries contain ${expectedSlice} slice.`)
}
