#!/usr/bin/env node
// Assembles a self-contained Squirmy desktop runtime directory for a target platform.
//
// Usage:
//   node scripts/bundle-runtime/bundle.mjs \
//     --target <darwin-arm64|darwin-x64|windows-x64|windows-arm64|linux-x64|linux-arm64> \
//     --out <dir> [--version <ver>] [--local-tools] [--skip-build] [--cache-dir <dir>]

import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..')
const VERSIONS_PATH = path.join(SCRIPT_DIR, 'versions.json')
const PRUNE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'prune-node-modules.mjs')

const TARGETS = {
  'darwin-arm64': { npmOs: 'darwin', npmCpu: 'arm64', windows: false, argon2Prebuilds: ['darwin-arm64', 'darwin-x64+arm64'] },
  'darwin-x64': { npmOs: 'darwin', npmCpu: 'x64', windows: false, argon2Prebuilds: ['darwin-x64', 'darwin-x64+arm64'] },
  'windows-x64': { npmOs: 'win32', npmCpu: 'x64', windows: true, argon2Prebuilds: ['win32-x64'] },
  'windows-arm64': { npmOs: 'win32', npmCpu: 'arm64', windows: true, argon2Prebuilds: ['win32-arm64', 'win32-x64'] },
  'linux-x64': { npmOs: 'linux', npmCpu: 'x64', npmLibc: 'glibc', windows: false, argon2Prebuilds: ['linux-x64'] },
  'linux-arm64': { npmOs: 'linux', npmCpu: 'arm64', npmLibc: 'glibc', windows: false, argon2Prebuilds: ['linux-arm64'] },
}

const PG_KEEP_BINS = new Set(['initdb', 'postgres', 'pg_ctl', 'pg_isready', 'pg_dump', 'pg_restore', 'createdb', 'psql'])
const PG_KEEP_EXTENSIONS = ['pg_trgm', 'plpgsql']

function usage() {
  console.log(`Usage:
  node scripts/bundle-runtime/bundle.mjs --target <target> --out <dir> [options]

Targets:
  ${Object.keys(TARGETS).join(', ')}

Options:
  --target <target>    Target platform and architecture (required)
  --out <dir>          Output directory for the assembled runtime (required)
  --version <ver>      Release version written to runtime-meta.json (default: SQUIRMY_VERSION or "dev")
  --local-tools        Copy host node/ffmpeg/ffprobe/fpcalc/postgres when host matches target
  --skip-build         Skip building workspace packages, server, and web app
  --cache-dir <dir>    Download cache directory (default: .cache/squirmy-runtime)
  --help               Show this help message`)
}

function hostTarget() {
  const osMap = { darwin: 'darwin', win32: 'windows', linux: 'linux' }
  const cpuMap = { arm64: 'arm64', x64: 'x64' }
  const osName = osMap[process.platform]
  const cpuName = cpuMap[process.arch]
  return osName && cpuName ? `${osName}-${cpuName}` : null
}

function exeName(name, isWindows) {
  return isWindows ? `${name}.exe` : name
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
    shell: options.shell ?? false,
    encoding: options.capture ? 'utf8' : undefined,
  })
  if (result.error) {
    throw new Error(`Failed to run ${cmd}: ${result.error.message}`, { cause: result.error })
  }
  if (result.status !== 0) {
    const stderr = options.capture && result.stderr ? `\n${result.stderr.trim()}` : ''
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(' ')}${stderr}`)
  }
  return result
}

/**
 * Runs npm through its JavaScript entry point with this Node. On Windows npm is a
 * .cmd script, which spawn cannot start without a shell.
 */
function npmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  return candidates.find(c => c && /\.c?js$/.test(c) && existsSync(c)) ?? null
}

function runNpm(args, options = {}) {
  const cli = npmCli()
  if (cli) return run(process.execPath, [cli, ...args], options)
  if (process.platform === 'win32') {
    throw new Error('Could not find npm-cli.js next to this Node; run the bundler with a Node that includes npm.')
  }
  return run('npm', args, options)
}

function which(name) {
  const cmd = process.platform === 'win32' ? 'where' : 'which'
  const res = spawnSync(cmd, [name], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' })
  if (res.status !== 0 || !res.stdout) return null
  const first = res.stdout.trim().split(/\r?\n/)[0]?.trim()
  return first && existsSync(first) ? first : null
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

const remoteChecksumCache = new Map()

async function resolveExpectedSha256(spec) {
  if (spec.sha256) return spec.sha256.toLowerCase()
  if (!spec.sha256Url) return null

  let body = remoteChecksumCache.get(spec.sha256Url)
  if (!body) {
    const res = await fetch(spec.sha256Url, { redirect: 'follow' })
    if (!res.ok) {
      throw new Error(`Failed to fetch checksum manifest ${spec.sha256Url}: HTTP ${res.status}`)
    }
    body = await res.text()
    remoteChecksumCache.set(spec.sha256Url, body)
  }

  const assetName = path.basename(new URL(spec.url).pathname)
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/)
    if (match && path.basename(match[2].trim()) === assetName) {
      return match[1].toLowerCase()
    }
  }
  throw new Error(`Asset ${assetName} not found in checksum manifest ${spec.sha256Url}`)
}

async function downloadCached(spec, cacheDir, cacheKey) {
  mkdirSync(cacheDir, { recursive: true })
  const urlObj = new URL(spec.url)
  const fileName = cacheKey ?? path.basename(urlObj.pathname)
  const destPath = path.join(cacheDir, fileName)
  const expected = await resolveExpectedSha256(spec)

  if (existsSync(destPath)) {
    if (!expected) {
      console.log(`  [cache] ${fileName}`)
      return destPath
    }
    const actual = await sha256File(destPath)
    if (actual === expected) {
      console.log(`  [cache] ${fileName} (sha256 ok)`)
      return destPath
    }
    console.warn(`  [cache] ${fileName} checksum mismatch, re-downloading`)
    rmSync(destPath, { force: true })
  }

  console.log(`  [fetch] ${spec.url}`)
  const res = await fetch(spec.url, { redirect: 'follow' })
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status}) for ${spec.url}`)
  }

  const tmpPath = `${destPath}.part-${process.pid}`
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmpPath))
    if (expected) {
      const actual = await sha256File(tmpPath)
      if (actual !== expected) {
        throw new Error(`SHA-256 mismatch for ${fileName}: expected ${expected}, got ${actual}`)
      }
    }
    renameSync(tmpPath, destPath)
  } catch (err) {
    rmSync(tmpPath, { force: true })
    throw err
  }
  return destPath
}

export async function settleAllOrThrow(promises) {
  const results = await Promise.allSettled(promises)
  const rejected = results.find((result) => result.status === 'rejected')
  if (rejected) throw rejected.reason
  return results.map((result) => result.value)
}

function runAsync(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: 'inherit',
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      shell: options.shell ?? false,
    })
    child.on('error', (err) => {
      reject(new Error(`Failed to run ${cmd}: ${err.message}`, { cause: err }))
    })
    child.on('exit', (code, signal) => {
      if (signal) {
        reject(new Error(`Command terminated by signal ${signal}: ${cmd} ${args.join(' ')}`))
      } else if (code !== 0) {
        reject(new Error(`Command failed (${code}): ${cmd} ${args.join(' ')}`))
      } else {
        resolve()
      }
    })
  })
}

async function extractArchiveAsync(archivePath, destDir) {
  mkdirSync(destDir, { recursive: true })
  const lower = archivePath.toLowerCase()
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    await runAsync('tar', ['-xzf', archivePath, '-C', destDir])
    return
  }
  if (lower.endsWith('.tar.xz') || lower.endsWith('.txz')) {
    await runAsync('tar', ['-xJf', archivePath, '-C', destDir])
    return
  }
  if (lower.endsWith('.zip') || lower.endsWith('.jar') || lower.endsWith('.vsix')) {
    if (process.platform === 'win32') {
      try {
        await runAsync('tar', ['-xf', archivePath, '-C', destDir])
        return
      } catch {
        // Fallback to PowerShell Expand-Archive (requires .zip extension).
      }
      let zipPath = archivePath
      let tempZip = null
      if (!lower.endsWith('.zip')) {
        tempZip = `${archivePath}.tmp.zip`
        copyFileSync(archivePath, tempZip)
        zipPath = tempZip
      }
      try {
        await runAsync('powershell.exe', [
          '-NoProfile',
          '-Command',
          `Expand-Archive -LiteralPath '${zipPath.replaceAll("'", "''")}' -DestinationPath '${destDir.replaceAll("'", "''")}' -Force`,
        ])
      } finally {
        if (tempZip) rmSync(tempZip, { force: true })
      }
      return
    }
    if (which('unzip')) {
      await runAsync('unzip', ['-q', '-o', archivePath, '-d', destDir])
    } else {
      await runAsync('tar', ['-xf', archivePath, '-C', destDir])
    }
    return
  }
  throw new Error(`Unsupported archive format: ${archivePath}`)
}

function findFileRecursive(dir, predicate) {
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, predicate)
      if (found) return found
    } else if (predicate(full, entry.name)) {
      return full
    }
  }
  return null
}

function copyExecutable(src, dest, isWindows) {
  const resolved = realpathSync(src)
  mkdirSync(path.dirname(dest), { recursive: true })
  copyFileSync(resolved, dest)
  if (!isWindows) {
    chmodSync(dest, 0o755)
  }
}

function isSharedLibName(name) {
  return (
    name.endsWith('.dll') ||
    name.endsWith('.dylib') ||
    name.endsWith('.so') ||
    /\.so\.[0-9.]+$/.test(name) ||
    /\.[0-9.]+\.dylib$/.test(name)
  )
}

function isPostgresJitFile(name) {
  // The tray sets jit = off, and the bundle excludes PostgreSQL's LLVM bitcode.
  return /^(?:libLLVM|llvmjit)/i.test(name)
}

function copyDirectoryFiltered(srcDir, destDir, filterFn, dereference = false) {
  if (!existsSync(srcDir)) return
  mkdirSync(destDir, { recursive: true })
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name)
    const dest = path.join(destDir, entry.name)
    if (!filterFn(src, entry)) continue
    const stat = dereference ? statSync(src) : lstatSync(src)
    if (stat.isSymbolicLink()) {
      cpSync(src, dest, { verbatimSymlinks: true, force: true })
    } else if (stat.isDirectory()) {
      copyDirectoryFiltered(src, dest, filterFn, dereference)
    } else {
      copyFileSync(src, dest)
      if (process.platform !== 'win32') {
        chmodSync(dest, stat.mode & 0o777)
      }
    }
  }
}

export function copyPostgresTree(srcRoot, outPgDir, targetInfo, options = {}) {
  const srcBin = options.binDir ?? path.join(srcRoot, 'bin')
  const srcLib = options.libDir ?? path.join(srcRoot, 'lib')
  const srcShare = options.shareDir ?? path.join(srcRoot, 'share')
  const dereference = options.dereference ?? false

  const dstBin = path.join(outPgDir, 'bin')
  const dstLib = path.join(outPgDir, 'lib')
  const dstShare = path.join(outPgDir, 'share')
  mkdirSync(dstBin, { recursive: true })
  mkdirSync(dstLib, { recursive: true })
  mkdirSync(dstShare, { recursive: true })

  // 1. Copy required PG binaries and any co-located shared libraries (DLLs/dylibs/so).
  const expectedBins = new Set([...PG_KEEP_BINS].map((b) => exeName(b, targetInfo.windows)))
  for (const entry of readdirSync(srcBin, { withFileTypes: true })) {
    const src = path.join(srcBin, entry.name)
    if (expectedBins.has(entry.name)) {
      copyExecutable(src, path.join(dstBin, entry.name), targetInfo.windows)
    } else if (!isPostgresJitFile(entry.name) && isSharedLibName(entry.name)) {
      const target = dereference ? realpathSync(src) : src
      cpSync(target, path.join(dstBin, entry.name), { verbatimSymlinks: !dereference, force: true })
    }
  }
  for (const binName of expectedBins) {
    if (!existsSync(path.join(dstBin, binName))) {
      throw new Error(`Required PostgreSQL binary missing after copy: ${binName} (from ${srcBin})`)
    }
  }

  // 2. Copy required shared libraries & loadable extensions (pg_trgm, plpgsql, charsets, libpq, etc.).
  const skipLibDirs = new Set(['pgxs', 'pkgconfig', 'bitcode', 'cmake'])
  copyDirectoryFiltered(
    srcLib,
    dstLib,
    (_src, entry) => {
      if (isPostgresJitFile(entry.name)) return false
      if (entry.isDirectory()) return !skipLibDirs.has(entry.name)
      if (entry.name.endsWith('.a') || entry.name.endsWith('.lib')) return false
      return isSharedLibName(entry.name)
    },
    dereference,
  )

  // 3. Copy share files needed for initdb, pg_trgm, timezone, and tsearch_data.
  //    Zonky places files directly under share/postgresql or share/; Homebrew uses share/postgresql@17.
  const shareCandidates = [
    path.join(srcShare, 'postgresql'),
    srcShare,
  ]
  const resolvedShare =
    shareCandidates.find(
      (dir) => existsSync(path.join(dir, 'postgres.bki')) || existsSync(path.join(dir, 'extension')),
    ) ?? srcShare

  const shareBase = path.basename(resolvedShare)
  const dstShareTarget =
    shareBase === 'postgresql' || shareBase.startsWith('postgresql@')
      ? path.join(dstShare, 'postgresql')
      : dstShare

  const copyFileEntry = (src, dest) => {
    if (dereference) {
      copyFileSync(realpathSync(src), dest)
    } else if (lstatSync(src).isSymbolicLink()) {
      cpSync(src, dest, { verbatimSymlinks: true, force: true })
    } else {
      copyFileSync(src, dest)
    }
  }

  const copySharePayload = (fromDir, toDir) => {
    mkdirSync(toDir, { recursive: true })
    for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
      const src = path.join(fromDir, entry.name)
      const dest = path.join(toDir, entry.name)
      const isDir = dereference ? statSync(src).isDirectory() : entry.isDirectory()
      if (isDir) {
        if (entry.name === 'timezone' || entry.name === 'timezonesets' || entry.name === 'tsearch_data') {
          cpSync(src, dest, { recursive: true, dereference, force: true })
        } else if (entry.name === 'extension') {
          mkdirSync(dest, { recursive: true })
          for (const extFile of readdirSync(src)) {
            if (PG_KEEP_EXTENSIONS.some((prefix) => extFile === `${prefix}.control` || extFile.startsWith(`${prefix}--`))) {
              copyFileEntry(path.join(src, extFile), path.join(dest, extFile))
            }
          }
        }
      } else if (
        entry.name.endsWith('.sql') ||
        entry.name.endsWith('.bki') ||
        entry.name.endsWith('.sample') ||
        entry.name.endsWith('.txt') ||
        entry.name.endsWith('.description') ||
        entry.name.endsWith('.shdescription') ||
        entry.name.endsWith('.conf')
      ) {
        copyFileEntry(src, dest)
      }
    }
  }

  copySharePayload(resolvedShare, dstShareTarget)
  // Also copy sibling share/postgresql if resolvedShare was share/ and share/postgresql exists.
  if (resolvedShare === srcShare && existsSync(path.join(srcShare, 'postgresql'))) {
    copySharePayload(path.join(srcShare, 'postgresql'), path.join(dstShare, 'postgresql'))
  }
}

/**
 * Standard DLLs present in System32 on a stock Windows 10/11 installation.
 * MSVC C/C++ runtime DLLs (vcruntime140*.dll, msvcp140*.dll, concrt140.dll, etc.)
 * are deliberately excluded so bundling fails if any binary imports them without
 * shipping them alongside the executable.
 */
const WINDOWS_SYSTEM_DLLS = new Set([
  'advapi32.dll',
  'avicap32.dll',
  'avrt.dll',
  'bcrypt.dll',
  'bcryptprimitives.dll',
  'cfgmgr32.dll',
  'comctl32.dll',
  'comdlg32.dll',
  'crypt32.dll',
  'd2d1.dll',
  'dbghelp.dll',
  'dnsapi.dll',
  'dwrite.dll',
  'gdi32.dll',
  'imm32.dll',
  'iphlpapi.dll',
  'kernel32.dll',
  'kernelbase.dll',
  'msimg32.dll',
  'msvcrt.dll',
  'ncrypt.dll',
  'netapi32.dll',
  'normaliz.dll',
  'ntdll.dll',
  'ole32.dll',
  'oleaut32.dll',
  'powrprof.dll',
  'psapi.dll',
  'rpcrt4.dll',
  'secur32.dll',
  'setupapi.dll',
  'shell32.dll',
  'shlwapi.dll',
  'ucrtbase.dll',
  'user32.dll',
  'userenv.dll',
  'usp10.dll',
  'uxtheme.dll',
  'version.dll',
  'winhttp.dll',
  'winmm.dll',
  'winspool.drv',
  'wintrust.dll',
  'wldap32.dll',
  'ws2_32.dll',
  'wsock32.dll',
])

const WINDOWS_API_SET_DLL = /^(?:api|ext)-ms-win-(?:core|crt|downlevel|eventing|security|service|shcore)-/

export function isWindowsSystemDll(dllName) {
  const lower = dllName.toLowerCase()
  return WINDOWS_SYSTEM_DLLS.has(lower) || WINDOWS_API_SET_DLL.test(lower)
}

/**
 * Reads the standard PE Import Directory Table (DataDirectory[1]) from a Windows
 * PE32 or PE32+ binary without external tools.
 */
export function parsePeImports(filePathOrBuffer) {
  const buf = typeof filePathOrBuffer === 'string' ? readFileSync(filePathOrBuffer) : Buffer.from(filePathOrBuffer)
  const label = typeof filePathOrBuffer === 'string' ? filePathOrBuffer : '<buffer>'

  if (buf.length < 64 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw new Error(`Not a valid PE binary (missing MZ header): ${label}`)
  }
  const peOffset = buf.readUInt32LE(0x3c)
  if (peOffset + 24 > buf.length || buf.readUInt32LE(peOffset) !== 0x00004550) {
    throw new Error(`Not a valid PE binary (missing PE signature): ${label}`)
  }

  const machine = buf.readUInt16LE(peOffset + 4)
  const numSections = buf.readUInt16LE(peOffset + 6)
  const optionalHeaderSize = buf.readUInt16LE(peOffset + 20)
  const optionalHeaderOffset = peOffset + 24
  if (optionalHeaderOffset + optionalHeaderSize > buf.length || optionalHeaderSize < 2) {
    throw new Error(`Truncated PE optional header: ${label}`)
  }

  const magic = buf.readUInt16LE(optionalHeaderOffset)
  let dataDirOffset
  if (magic === 0x20b) {
    // PE32+ (x64, ARM64)
    dataDirOffset = optionalHeaderOffset + 112
  } else if (magic === 0x10b) {
    // PE32 (x86)
    dataDirOffset = optionalHeaderOffset + 96
  } else {
    throw new Error(`Unsupported PE optional header magic 0x${magic.toString(16)}: ${label}`)
  }

  if (dataDirOffset > optionalHeaderOffset + optionalHeaderSize) {
    throw new Error(`Truncated PE data directories: ${label}`)
  }

  const numRvaAndSizes = buf.readUInt32LE(dataDirOffset - 4)
  const sectionsOffset = optionalHeaderOffset + optionalHeaderSize
  if (sectionsOffset + numSections * 40 > buf.length) {
    throw new Error(`Truncated PE section table: ${label}`)
  }

  const sections = []
  for (let i = 0; i < numSections; i += 1) {
    const off = sectionsOffset + i * 40
    sections.push({
      virtualSize: buf.readUInt32LE(off + 8),
      virtualAddress: buf.readUInt32LE(off + 12),
      sizeOfRawData: buf.readUInt32LE(off + 16),
      pointerToRawData: buf.readUInt32LE(off + 20),
    })
  }

  const rvaToOffset = (rva) => {
    for (const section of sections) {
      const span = Math.max(section.virtualSize, section.sizeOfRawData)
      if (rva >= section.virtualAddress && rva < section.virtualAddress + span) {
        const delta = rva - section.virtualAddress
        if (delta < section.sizeOfRawData) {
          const offset = section.pointerToRawData + delta
          return offset < buf.length ? offset : -1
        }
      }
    }
    return -1
  }

  const readCString = (offset) => {
    if (offset < 0 || offset >= buf.length) return null
    let end = offset
    while (end < buf.length && buf[end] !== 0) {
      end += 1
    }
    return buf.subarray(offset, end).toString('ascii')
  }

  const imports = []
  const seen = new Set()
  if (numRvaAndSizes > 1 && dataDirOffset + 16 <= optionalHeaderOffset + optionalHeaderSize) {
    const importTableRva = buf.readUInt32LE(dataDirOffset + 8)
    if (importTableRva !== 0) {
      let descOffset = rvaToOffset(importTableRva)
      if (descOffset < 0) {
        throw new Error(`Unmapped PE import directory RVA 0x${importTableRva.toString(16)}: ${label}`)
      }
      while (descOffset + 20 <= buf.length) {
        const originalFirstThunk = buf.readUInt32LE(descOffset)
        const nameRva = buf.readUInt32LE(descOffset + 12)
        const firstThunk = buf.readUInt32LE(descOffset + 16)
        if (originalFirstThunk === 0 && nameRva === 0 && firstThunk === 0) break
        const name = readCString(rvaToOffset(nameRva))
        if (name) {
          const key = name.toLowerCase()
          if (!seen.has(key)) {
            seen.add(key)
            imports.push(name)
          }
        }
        descOffset += 20
      }
    }
  }

  return { machine, imports }
}

export function copyVcRuntimeDlls(extractDir, dstBinDir, spec) {
  if (!spec?.dllDir || !Array.isArray(spec.dlls) || spec.dlls.length === 0) {
    throw new Error('Invalid vcruntime specification: dllDir and dlls are required')
  }
  if (/debug_nonredist/i.test(spec.dllDir)) {
    throw new Error(`Refusing to copy debug_nonredist CRT DLLs from ${spec.dllDir}`)
  }
  const srcDir = path.resolve(extractDir, ...spec.dllDir.split('/'))
  const rel = path.relative(extractDir, srcDir)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`vcruntime dllDir escapes archive root: ${spec.dllDir}`)
  }
  mkdirSync(dstBinDir, { recursive: true })
  for (const dllName of spec.dlls) {
    const src = path.join(srcDir, dllName)
    if (!existsSync(src)) {
      throw new Error(`Required MSVC runtime DLL missing from archive: ${spec.dllDir}/${dllName}`)
    }
    copyFileSync(src, path.join(dstBinDir, dllName))
  }
}

function collectPeFiles(dir, recursive = false) {
  if (!existsSync(dir)) return []
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (recursive) {
        files.push(...collectPeFiles(full, true))
      }
    } else if (/\.(?:exe|dll)$/i.test(entry.name)) {
      files.push(full)
    }
  }
  return files
}

/**
 * Verifies that every staged Windows executable and DLL in runtime/bin and
 * runtime/postgres/{bin,lib} only imports Windows system DLLs or DLLs present
 * in its runtime search directory.
 */
export function verifyWindowsPeDependencies(outDir) {
  const runtimeBinDir = path.join(outDir, 'bin')
  const pgBinDir = path.join(outDir, 'postgres', 'bin')
  const pgLibDir = path.join(outDir, 'postgres', 'lib')

  const pgBinFiles = collectPeFiles(pgBinDir, false)
  if (!pgBinFiles.some((f) => f.toLowerCase().endsWith('.exe'))) {
    throw new Error(`No Windows PostgreSQL executables found in ${pgBinDir}`)
  }

  const pgBinDlls = new Set(
    pgBinFiles.filter((f) => f.toLowerCase().endsWith('.dll')).map((f) => path.basename(f).toLowerCase()),
  )
  const pgLibFiles = collectPeFiles(pgLibDir, true)
  // Extension DLLs in postgres/lib/ are loaded by postgres.exe and import symbols exported by it.
  const pgHostExe = pgBinFiles
    .map((f) => path.basename(f).toLowerCase())
    .filter((name) => name === 'postgres.exe')
  const pgLibDlls = new Set([
    ...pgBinDlls,
    ...pgHostExe,
    ...pgLibFiles.filter((f) => f.toLowerCase().endsWith('.dll')).map((f) => path.basename(f).toLowerCase()),
  ])
  const runtimeBinFiles = collectPeFiles(runtimeBinDir, false)
  const runtimeBinDlls = new Set(
    runtimeBinFiles.filter((f) => f.toLowerCase().endsWith('.dll')).map((f) => path.basename(f).toLowerCase()),
  )

  const missingByDll = new Map()
  const groups = [
    { files: pgBinFiles, availableDlls: pgBinDlls },
    { files: pgLibFiles, availableDlls: pgLibDlls },
    { files: runtimeBinFiles, availableDlls: runtimeBinDlls },
  ]

  let checkedCount = 0
  for (const { files, availableDlls } of groups) {
    for (const file of files) {
      const { imports } = parsePeImports(file)
      checkedCount += 1
      for (const imp of imports) {
        if (isWindowsSystemDll(imp)) continue
        const key = imp.toLowerCase()
        if (availableDlls.has(key)) continue
        if (!missingByDll.has(key)) {
          missingByDll.set(key, { name: imp, importers: [] })
        }
        missingByDll.get(key).importers.push(path.relative(outDir, file).replaceAll('\\', '/'))
      }
    }
  }

  if (missingByDll.size > 0) {
    const details = [...missingByDll.values()]
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      .map(({ name, importers }) => {
        const sorted = [...new Set(importers)].sort()
        const shown = sorted.slice(0, 6).join(', ')
        const extra = sorted.length > 6 ? ` (+${sorted.length - 6} more)` : ''
        return `  - ${name} (imported by ${shown}${extra})`
      })
      .join('\n')
    throw new Error(`Windows PE dependency check failed; missing non-system DLLs:\n${details}`)
  }

  return { checkedCount }
}

function detectLocalPostgres() {
  const pgConfig = which('pg_config')
  if (pgConfig) {
    const readCfg = (flag) => {
      const res = spawnSync(pgConfig, [flag], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' })
      return res.status === 0 ? res.stdout.trim() : null
    }
    const binDir = readCfg('--bindir')
    const libDir = readCfg('--libdir')
    const pkgLibDir = readCfg('--pkglibdir')
    const shareDir = readCfg('--sharedir')
    const versionStr = readCfg('--version')
    if (binDir && shareDir && existsSync(path.join(binDir, exeName('postgres', process.platform === 'win32')))) {
      return {
        binDir,
        libDir: pkgLibDir && existsSync(pkgLibDir) ? pkgLibDir : libDir,
        shareDir,
        version: versionStr?.match(/(\d+(?:\.\d+)*)/)?.[1] ?? null,
      }
    }
  }

  const pgBin = which('postgres')
  if (!pgBin) return null
  const realBin = realpathSync(pgBin)
  const binDir = path.dirname(realBin)
  const prefix = path.dirname(binDir)
  const libDir = path.join(prefix, 'lib')
  const shareCandidates = [
    path.join(prefix, 'share', 'postgresql@17'),
    path.join(prefix, 'share', 'postgresql'),
    path.join(prefix, 'share'),
  ]
  const shareDir = shareCandidates.find((d) => existsSync(d))
  if (!existsSync(libDir) || !shareDir) return null
  return { binDir, libDir, shareDir, version: null }
}

async function stageBinaries({ target, targetInfo, versions, outDir, cacheDir, useLocal }) {
  const binDir = path.join(outDir, 'bin')
  const pgOutDir = path.join(outDir, 'postgres')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(pgOutDir, { recursive: true })

  const workDir = mkdtempSync(path.join(tmpdir(), 'squirmy-bundle-'))
  let detectedNodeVersion = versions.node.version
  let detectedPgVersion = versions.postgres.version

  try {
    // Stage independent toolchains concurrently so archive downloads, SHA-256 checks,
    // and decompression overlap across CPU cores.
    const stageNode = async () => {
      const nodeOut = path.join(binDir, exeName('node', targetInfo.windows))
      if (useLocal) {
        console.log(`  [local] node <- ${process.execPath}`)
        copyExecutable(process.execPath, nodeOut, targetInfo.windows)
        // Homebrew builds Node with --shared (libnode.<abi>.dylib via @rpath/../lib); copy it when present.
        const hostNodeLibDir = path.resolve(path.dirname(realpathSync(process.execPath)), '..', 'lib')
        if (existsSync(hostNodeLibDir)) {
          for (const entry of readdirSync(hostNodeLibDir)) {
            if (entry.startsWith('libnode') && isSharedLibName(entry)) {
              const dstLibDir = path.join(outDir, 'lib')
              mkdirSync(dstLibDir, { recursive: true })
              copyFileSync(realpathSync(path.join(hostNodeLibDir, entry)), path.join(dstLibDir, entry))
            }
          }
        }
        detectedNodeVersion = process.versions.node
        return
      }
      const spec = versions.node.targets[target]
      const archive = await downloadCached(spec, cacheDir)
      const extractDir = path.join(workDir, 'node')
      await extractArchiveAsync(archive, extractDir)
      const relParts = spec.bin.split('/')
      const topEntries = readdirSync(extractDir)
      let nodeSrc = null
      for (const top of topEntries) {
        const cand = path.join(extractDir, top, ...relParts)
        if (existsSync(cand)) {
          nodeSrc = cand
          break
        }
      }
      if (!nodeSrc) {
        nodeSrc = findFileRecursive(extractDir, (_full, name) => name === exeName('node', targetInfo.windows))
      }
      if (!nodeSrc) throw new Error(`Could not locate node binary inside ${archive}`)
      copyExecutable(nodeSrc, nodeOut, targetInfo.windows)
    }

    const stageFfmpeg = async () => {
      const ffmpegOut = path.join(binDir, exeName('ffmpeg', targetInfo.windows))
      const ffprobeOut = path.join(binDir, exeName('ffprobe', targetInfo.windows))
      const localFfmpeg = useLocal ? which('ffmpeg') : null
      const localFfprobe = useLocal ? which('ffprobe') : null
      if (localFfmpeg && localFfprobe) {
        console.log(`  [local] ffmpeg <- ${localFfmpeg}`)
        console.log(`  [local] ffprobe <- ${localFfprobe}`)
        copyExecutable(localFfmpeg, ffmpegOut, targetInfo.windows)
        copyExecutable(localFfprobe, ffprobeOut, targetInfo.windows)
        return
      }
      const spec = versions.ffmpeg.targets[target]
      if (spec.archive) {
        const archive = await downloadCached(spec.archive, cacheDir)
        const extractDir = path.join(workDir, 'ffmpeg')
        await extractArchiveAsync(archive, extractDir)
        const ffSrc = findFileRecursive(extractDir, (_f, n) => n === exeName('ffmpeg', targetInfo.windows))
        const fpSrc = findFileRecursive(extractDir, (_f, n) => n === exeName('ffprobe', targetInfo.windows))
        if (!ffSrc || !fpSrc) {
          throw new Error(`Could not locate ffmpeg/ffprobe inside ${archive}`)
        }
        copyExecutable(ffSrc, ffmpegOut, targetInfo.windows)
        copyExecutable(fpSrc, ffprobeOut, targetInfo.windows)
        return
      }
      const [ffArchive, fpArchive] = await settleAllOrThrow([
        downloadCached(spec.ffmpeg, cacheDir, `ffmpeg-${versions.ffmpeg.version}-${target}.zip`),
        downloadCached(spec.ffprobe, cacheDir, `ffprobe-${versions.ffmpeg.version}-${target}.zip`),
      ])
      const ffDir = path.join(workDir, 'ffmpeg-bin')
      const fpDir = path.join(workDir, 'ffprobe-bin')
      await settleAllOrThrow([extractArchiveAsync(ffArchive, ffDir), extractArchiveAsync(fpArchive, fpDir)])
      const ffSrc = findFileRecursive(ffDir, (_f, n) => n === exeName('ffmpeg', targetInfo.windows))
      const fpSrc = findFileRecursive(fpDir, (_f, n) => n === exeName('ffprobe', targetInfo.windows))
      if (!ffSrc || !fpSrc) throw new Error('Could not locate extracted ffmpeg or ffprobe binary')
      copyExecutable(ffSrc, ffmpegOut, targetInfo.windows)
      copyExecutable(fpSrc, ffprobeOut, targetInfo.windows)
    }

    const stageFpcalc = async () => {
      const fpcalcOut = path.join(binDir, exeName('fpcalc', targetInfo.windows))
      const localFpcalc = useLocal ? which('fpcalc') : null
      if (localFpcalc) {
        console.log(`  [local] fpcalc <- ${localFpcalc}`)
        copyExecutable(localFpcalc, fpcalcOut, targetInfo.windows)
        return
      }
      const spec = versions.fpcalc.targets[target]
      const archive = await downloadCached(spec, cacheDir)
      const extractDir = path.join(workDir, 'fpcalc')
      await extractArchiveAsync(archive, extractDir)
      const fpcalcSrc = findFileRecursive(extractDir, (_f, n) => n === exeName('fpcalc', targetInfo.windows))
      if (!fpcalcSrc) throw new Error(`Could not locate fpcalc binary inside ${archive}`)
      copyExecutable(fpcalcSrc, fpcalcOut, targetInfo.windows)
    }

    const stagePostgresAndVcRuntime = async () => {
      const vcPromise = targetInfo.windows
        ? (async () => {
            const vcSpec = versions.vcruntime?.targets?.[target]
            if (!vcSpec) {
              throw new Error(`Missing vcruntime target specification for ${target} in versions.json`)
            }
            const vcArchive = await downloadCached(vcSpec, cacheDir)
            const vcExtractDir = path.join(workDir, 'vcruntime')
            await extractArchiveAsync(vcArchive, vcExtractDir)
            return { vcSpec, vcExtractDir }
          })()
        : Promise.resolve(null)

      const pgPromise = (async () => {
        const localPg = useLocal ? detectLocalPostgres() : null
        if (localPg) {
          console.log(`  [local] postgres <- ${localPg.binDir}`)
          copyPostgresTree(path.dirname(localPg.binDir), pgOutDir, targetInfo, {
            binDir: localPg.binDir,
            libDir: localPg.libDir,
            shareDir: localPg.shareDir,
            dereference: true,
          })
          if (localPg.version) detectedPgVersion = localPg.version
          return
        }
        const spec = versions.postgres.targets[target]
        const archivePath = await downloadCached(spec, cacheDir)
        const pgExtractDir = path.join(workDir, 'pg-root')
        if (spec.format === 'zonky-jar') {
          const jarDir = path.join(workDir, 'pg-jar')
          await extractArchiveAsync(archivePath, jarDir)
          const txz = findFileRecursive(jarDir, (_f, name) => name.endsWith('.txz') || name.endsWith('.tar.xz'))
          if (!txz) throw new Error(`No embedded PostgreSQL .txz payload found in ${archivePath}`)
          await extractArchiveAsync(txz, pgExtractDir)
        } else {
          await extractArchiveAsync(archivePath, pgExtractDir)
        }
        const initdbName = exeName('initdb', targetInfo.windows)
        const initdbPath = findFileRecursive(pgExtractDir, (_f, name) => name === initdbName)
        if (!initdbPath) throw new Error(`Could not locate ${initdbName} inside ${archivePath}`)
        const pgSrcRoot = path.dirname(path.dirname(initdbPath))
        copyPostgresTree(pgSrcRoot, pgOutDir, targetInfo)
      })()

      // Wait for both Postgres and vcruntime to settle so failure in one never leaves
      // the sibling extractor running during workDir cleanup or triggers unhandledRejection.
      const [, vc] = await settleAllOrThrow([pgPromise, vcPromise])
      if (vc) {
        copyVcRuntimeDlls(vc.vcExtractDir, path.join(pgOutDir, 'bin'), vc.vcSpec)
        console.log(`  [vcruntime] staged ${vc.vcSpec.dlls.join(', ')} (${versions.vcruntime.version}) into postgres/bin`)
      }
    }

    await settleAllOrThrow([stageNode(), stageFfmpeg(), stageFpcalc(), stagePostgresAndVcRuntime()])
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  if (targetInfo.windows) {
    const { checkedCount } = verifyWindowsPeDependencies(outDir)
    console.log(`  [verify] checked Windows PE imports across ${checkedCount} binaries (0 missing DLLs)`)
  }

  return { nodeVersion: detectedNodeVersion, pgVersion: detectedPgVersion }
}

function pruneArgon2Prebuilds(appDir, targetInfo) {
  const prebuildsDir = path.join(appDir, 'node_modules', 'argon2', 'prebuilds')
  if (!existsSync(prebuildsDir)) return
  const keep = new Set(targetInfo.argon2Prebuilds)
  for (const entry of readdirSync(prebuildsDir)) {
    if (!keep.has(entry)) {
      rmSync(path.join(prebuildsDir, entry), { recursive: true, force: true })
    }
  }
}

const ADAPTER_ID = /^[a-z][a-z0-9-]{0,39}$/

/**
 * The adapters the tray can run, and the packages in adapters/ they are built on.
 *
 * An adapter is managed when its folder has an adapter.json (docs/tray-and-relay.md).
 * Those ship in the runtime; the rest of adapters/ ships only where a managed adapter
 * depends on it, the way the provider kit does. A manifest the tray would refuse
 * fails the build here instead of shipping.
 *
 * `packages` lists every folder to ship, dependencies before the packages that use
 * them, which is also the order to build them in.
 */
export function findManagedAdapters(repoRoot) {
  const adaptersDir = path.join(repoRoot, 'adapters')
  if (!existsSync(adaptersDir)) return { managed: [], packages: [] }

  const byName = new Map()
  for (const entry of readdirSync(adaptersDir, { withFileTypes: true })) {
    const dir = path.join(adaptersDir, entry.name)
    const manifestPath = path.join(dir, 'package.json')
    if (!entry.isDirectory() || !existsSync(manifestPath)) continue
    const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
    byName.set(pkg.name, { folder: entry.name, dir, name: pkg.name, dependencies: Object.keys(pkg.dependencies ?? {}) })
  }

  const managed = []
  for (const pkg of [...byName.values()].sort((a, b) => a.folder.localeCompare(b.folder))) {
    const adapterJson = path.join(pkg.dir, 'adapter.json')
    if (!existsSync(adapterJson)) continue
    const where = `adapters/${pkg.folder}/adapter.json`
    let manifest
    try {
      manifest = JSON.parse(readFileSync(adapterJson, 'utf8'))
    } catch (err) {
      throw new Error(`${where} is not valid JSON: ${err.message}`, { cause: err })
    }
    if (typeof manifest.id !== 'string' || !ADAPTER_ID.test(manifest.id)) {
      throw new Error(`${where}: id must match ${ADAPTER_ID}`)
    }
    if (managed.some((other) => other.id === manifest.id)) {
      throw new Error(`${where}: adapter id "${manifest.id}" is used twice`)
    }
    const entry = typeof manifest.entry === 'string' ? manifest.entry : ''
    const inside = path.relative(pkg.dir, path.resolve(pkg.dir, entry))
    if (!entry || path.isAbsolute(entry) || inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) {
      throw new Error(`${where}: entry must be a file inside the adapter folder`)
    }
    managed.push({ ...pkg, id: manifest.id, entry })
  }

  const packages = []
  const visit = (pkg) => {
    if (packages.includes(pkg)) return
    for (const dependency of pkg.dependencies) {
      const local = byName.get(dependency)
      if (local) visit(local)
    }
    packages.push(pkg)
  }
  for (const adapter of managed) visit(byName.get(adapter.name))
  return { managed, packages }
}

/** Node's own lookup: the nearest node_modules folder, walking up from `from`. */
function resolvesFrom(from, name) {
  for (let directory = from; ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, 'node_modules', name, 'package.json'))) return true
    if (path.dirname(directory) === directory) return false
  }
}

/**
 * Checks each staged adapter the way the tray will use it: the manifest and entry are
 * there, and every dependency resolves from the adapter's folder. This runs for every
 * target, including the ones this machine cannot execute.
 */
export function verifyStagedAdapters(appDir, adapters) {
  for (const pkg of adapters.packages) {
    const dir = path.join(appDir, 'adapters', pkg.folder)
    for (const dependency of pkg.dependencies) {
      if (!resolvesFrom(dir, dependency)) {
        throw new Error(`Bundled adapters/${pkg.folder} cannot resolve its dependency ${dependency}`)
      }
    }
  }
  for (const adapter of adapters.managed) {
    const dir = path.join(appDir, 'adapters', adapter.folder)
    for (const file of ['adapter.json', 'package.json', adapter.entry]) {
      if (!existsSync(path.join(dir, file))) {
        throw new Error(`Bundled adapter ${adapter.id} is missing ${file}`)
      }
    }
  }
}

/**
 * Removes links whose target is gone: the command shims in node_modules/.bin of the
 * packages pruned above. The release archive is packed with links followed, which a
 * dangling link cannot be, and the updater refuses an archive that contains a link.
 */
export function removeDanglingLinks(dir) {
  let removed = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      if (!existsSync(full)) {
        rmSync(full, { force: true })
        removed += 1
      }
    } else if (entry.isDirectory()) {
      removed += removeDanglingLinks(full)
    }
  }
  return removed
}

function stageApp({ target, targetInfo, outDir, skipBuild }) {
  const adapters = findManagedAdapters(REPO_ROOT)
  if (!skipBuild) {
    console.log('Building workspace packages, server, web app, and managed adapters...')
    runNpm(['run', 'build:packages'])
    runNpm(['run', 'build', '-w', '@squirmy/server'])
    runNpm(['run', 'build', '-w', '@squirmy/web'])
    for (const pkg of adapters.packages) {
      runNpm(['run', 'build', '-w', pkg.name])
    }
  }

  const requiredOutputs = [
    path.join(REPO_ROOT, 'packages', 'contracts', 'dist'),
    path.join(REPO_ROOT, 'packages', 'client-core', 'dist'),
    path.join(REPO_ROOT, 'apps', 'server', 'dist', 'index.js'),
    path.join(REPO_ROOT, 'apps', 'web', 'dist', 'index.html'),
    ...adapters.packages.map((pkg) => path.join(pkg.dir, 'dist')),
    ...adapters.managed.map((adapter) => path.join(adapter.dir, adapter.entry)),
  ]
  for (const required of requiredOutputs) {
    if (!existsSync(required)) {
      throw new Error(`Missing build output: ${path.relative(REPO_ROOT, required)} (run without --skip-build)`)
    }
  }

  const appDir = path.join(outDir, 'app')
  mkdirSync(appDir, { recursive: true })

  // Copy manifests needed for workspace-aware npm ci (matches Dockerfile dependency stage).
  const manifestFiles = [
    'package.json',
    'package-lock.json',
    'apps/desktop/vendor/appdmg-image-size/package.json',
    'apps/desktop/vendor/appdmg-image-size/index.cjs',
    'packages/contracts/package.json',
    'packages/client-core/package.json',
    'apps/server/package.json',
    'apps/web/package.json',
    'apps/mobile/package.json',
    ...adapters.packages.map((pkg) => `adapters/${pkg.folder}/package.json`),
  ]
  for (const rel of manifestFiles) {
    const src = path.join(REPO_ROOT, rel)
    if (!existsSync(src)) continue
    const dest = path.join(appDir, rel)
    mkdirSync(path.dirname(dest), { recursive: true })
    copyFileSync(src, dest)
  }

  // Install pruned production dependencies of the server and the managed adapters for
  // the target platform. An adapter runs from app/adapters/<folder>, so Node finds
  // its dependencies, the provider kit among them, in app/node_modules.
  const npmArgs = [
    'ci',
    '--ignore-scripts',
    '--omit=dev',
    '--no-audit',
    '--no-fund',
    `--os=${targetInfo.npmOs}`,
    `--cpu=${targetInfo.npmCpu}`,
  ]
  if (targetInfo.npmLibc) {
    npmArgs.push(`--libc=${targetInfo.npmLibc}`)
  }
  npmArgs.push('-w', '@squirmy/server')
  for (const adapter of adapters.managed) {
    npmArgs.push('-w', adapter.name)
  }

  console.log(`Installing production server and adapter dependencies for ${target}...`)
  runNpm(npmArgs, { cwd: appDir })

  // If building natively and argon2 lacks a matching prebuild, compile it explicitly.
  const hasArgon2Prebuild = targetInfo.argon2Prebuilds.some((dir) =>
    existsSync(path.join(appDir, 'node_modules', 'argon2', 'prebuilds', dir)),
  )
  if (!hasArgon2Prebuild && hostTarget() === target) {
    console.log('Rebuilding argon2 native addon for host target...')
    runNpm(['rebuild', 'argon2'], { cwd: appDir })
  }
  pruneArgon2Prebuilds(appDir, targetInfo)

  console.log('Pruning packages the server and adapters do not use from node_modules...')
  run(process.execPath, [PRUNE_SCRIPT, 'apps/server', ...adapters.managed.map((adapter) => `adapters/${adapter.folder}`)], {
    cwd: appDir,
  })

  removeDanglingLinks(path.join(appDir, 'node_modules'))

  // Copy compiled artifacts and Drizzle migrations.
  cpSync(path.join(REPO_ROOT, 'packages', 'contracts', 'dist'), path.join(appDir, 'packages', 'contracts', 'dist'), {
    recursive: true,
    force: true,
  })
  cpSync(
    path.join(REPO_ROOT, 'packages', 'client-core', 'dist'),
    path.join(appDir, 'packages', 'client-core', 'dist'),
    { recursive: true, force: true },
  )
  cpSync(path.join(REPO_ROOT, 'apps', 'server', 'dist'), path.join(appDir, 'apps', 'server', 'dist'), {
    recursive: true,
    force: true,
  })
  const drizzleSrc = path.join(REPO_ROOT, 'apps', 'server', 'drizzle')
  if (existsSync(drizzleSrc)) {
    cpSync(drizzleSrc, path.join(appDir, 'apps', 'server', 'drizzle'), { recursive: true, force: true })
  }
  cpSync(path.join(REPO_ROOT, 'apps', 'web', 'dist'), path.join(appDir, 'apps', 'web', 'dist'), {
    recursive: true,
    force: true,
  })

  // Managed adapters and the packages in adapters/ they are built on: compiled output
  // beside the package.json staged above, plus the manifest the tray looks for. Nothing
  // else from adapters/ is staged, so an adapter without a manifest is not shipped.
  for (const pkg of adapters.packages) {
    const dest = path.join(appDir, 'adapters', pkg.folder)
    cpSync(path.join(pkg.dir, 'dist'), path.join(dest, 'dist'), { recursive: true, force: true })
  }
  for (const adapter of adapters.managed) {
    copyFileSync(path.join(adapter.dir, 'adapter.json'), path.join(appDir, 'adapters', adapter.folder, 'adapter.json'))
  }
  // npm also leaves folders behind for the workspaces in adapters/ that are not
  // staged, and links each adapter into node_modules under its own name, which
  // nothing imports and which would be packed as a second copy.
  const stagedAdapters = path.join(appDir, 'adapters')
  if (existsSync(stagedAdapters)) {
    const shipped = new Set(adapters.packages.map((pkg) => pkg.folder))
    for (const folder of readdirSync(stagedAdapters)) {
      if (!shipped.has(folder)) rmSync(path.join(stagedAdapters, folder), { recursive: true, force: true })
    }
    if (shipped.size === 0) rmSync(stagedAdapters, { recursive: true, force: true })
  }
  for (const adapter of adapters.managed) {
    rmSync(path.join(appDir, 'node_modules', ...adapter.name.split('/')), { recursive: true, force: true })
  }
  verifyStagedAdapters(appDir, adapters)
  if (adapters.managed.length > 0) {
    console.log(`Bundled managed adapters: ${adapters.managed.map((adapter) => adapter.id).join(', ')}`)
  }

  // Remove staging-only manifests and unused workspace stubs that are not part of the runtime app.
  rmSync(path.join(appDir, 'package-lock.json'), { force: true })
  rmSync(path.join(appDir, 'apps', 'mobile'), { recursive: true, force: true })
  rmSync(path.join(appDir, 'apps', 'web', 'package.json'), { force: true })
}

function stageLicenses(outDir, versions, targetInfo) {
  const licensesDir = path.join(outDir, 'LICENSES')
  mkdirSync(licensesDir, { recursive: true })

  const repoLicense = path.join(REPO_ROOT, 'LICENSE')
  if (existsSync(repoLicense)) {
    copyFileSync(repoLicense, path.join(licensesDir, 'SQUIRMY-AGPL-3.0.txt'))
  }

  const vcRuntimeNotice =
    targetInfo?.windows && versions.vcruntime
      ? `
6. Microsoft Visual C++ Redistributable Runtime Libraries (${versions.vcruntime.version})
   License: Microsoft Software License Terms for Microsoft Visual Studio (Redistributable Code)
   Homepage: https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist
   Redistributable DLLs (${(versions.vcruntime.targets?.[targetInfo.target]?.dlls ?? ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']).join(', ')})
   bundled alongside PostgreSQL for app-local execution on Windows.
`
      : ''

  const notices = `Squirmy Desktop Runtime - Third-Party Notices
=============================================

Squirmy itself is licensed under the GNU Affero General Public License v3.0
(AGPL-3.0-only). See SQUIRMY-AGPL-3.0.txt in this directory.
Source code: https://github.com/IsaacThoman/squirmy

This runtime bundle redistributes the following third-party software:

1. Node.js (${versions.node.version})
   License: MIT License
   Homepage: https://nodejs.org/

2. PostgreSQL (${versions.postgres.version}) via theseus-rs/postgresql-binaries
   License: PostgreSQL License (PostgreSQL), Apache-2.0 (packaging)
   Homepage: https://www.postgresql.org/

3. FFmpeg & FFprobe (${versions.ffmpeg.version})
   License: GNU General Public License v3.0 (GPL-3.0)
   Homepage: https://ffmpeg.org/
   Static builds sourced from Martin Riedl (macOS) and BtbN/FFmpeg-Builds (Linux/Windows).
   Corresponding source code is available from https://ffmpeg.org/download.html
   and the respective build repositories.

4. Chromaprint / fpcalc (${versions.fpcalc.version})
   License: MIT License / LGPL-2.1-or-later
   Homepage: https://acoustid.org/chromaprint

5. Node.js Dependencies of the Server and the Bundled Adapters (app/node_modules)
   License texts for bundled npm packages are preserved inside their respective
   package directories under app/node_modules/. The adapters under app/adapters/
   are part of Squirmy and carry its license.
${vcRuntimeNotice}`
  writeFileSync(path.join(licensesDir, 'THIRD-PARTY-NOTICES.txt'), notices, 'utf8')
}

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      out: { type: 'string' },
      version: { type: 'string' },
      'local-tools': { type: 'boolean', default: false },
      'skip-build': { type: 'boolean', default: false },
      'cache-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  })

  if (values.help) {
    usage()
    return
  }

  const target = values.target
  const outArg = values.out
  if (!target || !outArg) {
    usage()
    process.exitCode = 1
    return
  }

  const targetInfo = TARGETS[target]
  if (!targetInfo) {
    console.error(`Unknown --target "${target}". Supported targets: ${Object.keys(TARGETS).join(', ')}`)
    process.exitCode = 1
    return
  }

  const versions = JSON.parse(readFileSync(VERSIONS_PATH, 'utf8'))
  const outDir = path.resolve(outArg)
  const cacheDir = path.resolve(values['cache-dir'] ?? path.join(REPO_ROOT, '.cache', 'squirmy-runtime'))
  const version = (values.version ?? process.env.SQUIRMY_VERSION ?? 'dev').trim() || 'dev'

  let useLocal = Boolean(values['local-tools'])
  const currentHost = hostTarget()
  if (useLocal && currentHost !== target) {
    console.warn(
      `Warning: --local-tools requested for ${target} on host ${currentHost ?? 'unknown'}; falling back to downloading target binaries.`,
    )
    useLocal = false
  }

  console.log(`Bundling Squirmy runtime v${version} for ${target} -> ${outDir}`)
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  console.log('Staging native binaries (Node.js, FFmpeg, fpcalc, PostgreSQL)...')
  const { nodeVersion, pgVersion } = await stageBinaries({
    target,
    targetInfo,
    versions,
    outDir,
    cacheDir,
    useLocal,
  })

  stageApp({ target, targetInfo, outDir, skipBuild: Boolean(values['skip-build']) })
  stageLicenses(outDir, versions, { ...targetInfo, target })

  const meta = {
    version,
    target,
    nodeVersion,
    pgVersion,
    createdAt: new Date().toISOString(),
  }
  writeFileSync(path.join(outDir, 'runtime-meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  console.log(`Done. Runtime written to ${outDir}`)
}

if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}
