#!/usr/bin/env node
// Verifies that every Mach-O binary under one or more file/directory paths
// contains the expected macOS architecture slice (arm64 or x86_64).
//
// Usage:
//   node packaging/macos/verify-macho-arch.mjs --arch <arm64|x64|x86_64> <path> [more ...]

import { execFileSync } from 'node:child_process'
import { closeSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const THIN_MACHO_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xcefaedfe, // MH_CIGAM
  0xfeedfacf, // MH_MAGIC_64
  0xcffaedfe, // MH_CIGAM_64
])

const FAT_MACHO_BE_MAGICS = new Set([
  0xcafebabe, // FAT_MAGIC (shares 4-byte prefix with Java .class files)
  0xcafebabf, // FAT_MAGIC_64
])

const FAT_MACHO_LE_MAGICS = new Set([
  0xbebafeca, // FAT_CIGAM
  0xbfbafeca, // FAT_CIGAM_64
])

// Universal Mach-O binaries contain a small number of architecture slices, whereas
// Java .class files store minor_version/major_version (>= 45) in bytes 4..7.
const MAX_FAT_ARCH_SLICES = 20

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
    const buf = Buffer.allocUnsafe(8)
    const bytesRead = readSync(fd, buf, 0, 8, 0)
    if (bytesRead < 4) return false
    const magic = buf.readUInt32BE(0)
    if (THIN_MACHO_MAGICS.has(magic)) return true
    if (bytesRead < 8) return false
    if (FAT_MACHO_BE_MAGICS.has(magic)) {
      const nfatArch = buf.readUInt32BE(4)
      return nfatArch >= 1 && nfatArch <= MAX_FAT_ARCH_SLICES
    }
    if (FAT_MACHO_LE_MAGICS.has(magic)) {
      const nfatArch = buf.readUInt32LE(4)
      return nfatArch >= 1 && nfatArch <= MAX_FAT_ARCH_SLICES
    }
    return false
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function collectMachOFiles(targetPath, out, isRoot) {
  let stat
  try {
    stat = lstatSync(targetPath)
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      if (isRoot) throw new Error(`Path does not exist: ${targetPath}`, { cause: err })
      return
    }
    throw err
  }
  if (stat.isSymbolicLink()) return
  if (stat.isFile()) {
    if (isMachOFile(targetPath)) out.push(targetPath)
    return
  }
  if (stat.isDirectory()) {
    for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
      collectMachOFiles(path.join(targetPath, entry.name), out, false)
    }
  }
}

export function verifyMachOArch(paths, arch, readArchs = (filePath) =>
  execFileSync('lipo', ['-archs', filePath], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean)) {
  const expectedSlice = normalizeExpectedSlice(arch)
  const files = []
  for (const targetPath of paths) {
    collectMachOFiles(path.resolve(targetPath), files, true)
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

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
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
