#!/usr/bin/env node
// Generates and signs (or verifies) the Squirmy desktop auto-update manifest.json
// using Ed25519 via Node's built-in node:crypto module.
//
// Usage:
//   Generate a new Ed25519 keypair:
//     node scripts/bundle-runtime/sign-manifest.mjs --generate-keypair
//
//   Generate & sign manifest.json + manifest.json.sig:
//     node scripts/bundle-runtime/sign-manifest.mjs \
//       --version 1.2.3 --dir ./dist-release \
//       --base-url https://github.com/IsaacThoman/squirmy/releases/download/v1.2.3 \
//       --private-key-env SQUIRMY_UPDATE_SIGNING_KEY
//
//   Verify manifest.json against manifest.json.sig:
//     node scripts/bundle-runtime/sign-manifest.mjs \
//       --verify --manifest ./dist-release/manifest.json --public-key <base64>

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

const KNOWN_TARGETS = [
  'darwin-arm64',
  'darwin-x64',
  'windows-x64',
  'windows-arm64',
  'linux-x64',
  'linux-arm64',
]

const GO_PLATFORM_KEY = {
  'darwin-arm64': 'darwin-arm64',
  'darwin-x64': 'darwin-amd64',
  'windows-x64': 'windows-amd64',
  'windows-arm64': 'windows-arm64',
  'linux-x64': 'linux-amd64',
  'linux-arm64': 'linux-arm64',
}

function usage() {
  console.log(`Usage:
  node scripts/bundle-runtime/sign-manifest.mjs --generate-keypair

  node scripts/bundle-runtime/sign-manifest.mjs \\
    --version <ver> --dir <release-dir> --base-url <url> \\
    [--private-key-env SQUIRMY_UPDATE_SIGNING_KEY] [--out <dir>] \\
    [--release-notes <url>] [--changelog <text>] [--allow-unsigned]

  node scripts/bundle-runtime/sign-manifest.mjs \\
    --verify --manifest <path> [--signature <path>] \\
    (--public-key <base64> | --public-key-env <ENV>)`)
}

function parsePrivateKey(rawInput) {
  const trimmed = rawInput.trim()
  if (trimmed.includes('-----BEGIN')) {
    return createPrivateKey(trimmed)
  }
  const bytes = Buffer.from(trimmed, 'base64')
  if (bytes.length === 32) {
    return createPrivateKey({
      key: Buffer.concat([PKCS8_ED25519_PREFIX, bytes]),
      format: 'der',
      type: 'pkcs8',
    })
  }
  if (bytes.length === 64) {
    // Go crypto/ed25519.PrivateKey is 32-byte seed || 32-byte public key.
    return createPrivateKey({
      key: Buffer.concat([PKCS8_ED25519_PREFIX, bytes.subarray(0, 32)]),
      format: 'der',
      type: 'pkcs8',
    })
  }
  return createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' })
}

function parsePublicKey(rawInput) {
  const trimmed = rawInput.trim()
  if (trimmed.includes('-----BEGIN')) {
    return createPublicKey(trimmed)
  }
  const bytes = Buffer.from(trimmed, 'base64')
  if (bytes.length === 32) {
    return createPublicKey({
      key: Buffer.concat([SPKI_ED25519_PREFIX, bytes]),
      format: 'der',
      type: 'spki',
    })
  }
  return createPublicKey({ key: bytes, format: 'der', type: 'spki' })
}

function generateKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' })
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const rawSeed = pkcs8.subarray(pkcs8.length - 32)
  const rawPub = spki.subarray(spki.length - 32)

  console.log('# Store SQUIRMY_UPDATE_SIGNING_KEY as a GitHub Actions secret (never commit it).')
  console.log('# Embed SQUIRMY_UPDATE_PUBLIC_KEY in apps/tray for signature verification.')
  console.log(`SQUIRMY_UPDATE_SIGNING_KEY=${rawSeed.toString('base64')}`)
  console.log(`SQUIRMY_UPDATE_PUBLIC_KEY=${rawPub.toString('base64')}`)
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function detectTarget(filename) {
  const lower = filename.toLowerCase()
  for (const target of KNOWN_TARGETS) {
    if (lower.includes(target)) return target
  }
  // Support common aliases emitted by packaging tools (amd64, x86_64, aarch64, win64).
  if (lower.includes('darwin') || lower.includes('macos') || lower.endsWith('.dmg')) {
    if (lower.includes('arm64') || lower.includes('aarch64')) return 'darwin-arm64'
    if (lower.includes('x64') || lower.includes('amd64') || lower.includes('x86_64')) return 'darwin-x64'
  }
  if (lower.includes('win') || lower.endsWith('.exe') || lower.endsWith('.msi')) {
    if (lower.includes('arm64') || lower.includes('aarch64')) return 'windows-arm64'
    if (lower.includes('x64') || lower.includes('amd64') || lower.includes('x86_64') || lower.includes('win64')) {
      return 'windows-x64'
    }
  }
  if (
    lower.includes('linux') ||
    lower.endsWith('.deb') ||
    lower.endsWith('.rpm') ||
    lower.endsWith('.appimage')
  ) {
    if (lower.includes('arm64') || lower.includes('aarch64')) return 'linux-arm64'
    if (lower.includes('x64') || lower.includes('amd64') || lower.includes('x86_64')) return 'linux-x64'
  }
  return null
}

function detectKind(filename) {
  const lower = filename.toLowerCase()
  if (lower.includes('runtime')) return 'runtime'
  if (lower.endsWith('.dmg')) return 'dmg'
  if (lower.endsWith('.exe')) return 'installer-exe'
  if (lower.endsWith('.msi')) return 'installer-msi'
  if (lower.endsWith('.deb')) return 'deb'
  if (lower.endsWith('.rpm')) return 'rpm'
  if (lower.endsWith('.appimage')) return 'appimage'
  if (lower.endsWith('.zip')) return 'portable-zip'
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'tarball'
  return 'archive'
}

function shouldSkipFile(filename) {
  if (filename.startsWith('.')) return true
  const lower = filename.toLowerCase()
  return (
    lower === 'manifest.json' ||
    lower === 'manifest.json.sig' ||
    lower === 'manifest-envelope.json' ||
    lower.endsWith('.sig') ||
    lower.endsWith('.sha256') ||
    lower.startsWith('sha256sums')
  )
}

function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

async function generateAndSign(values) {
  const version = values.version?.trim()
  const dir = values.dir
  const baseUrl = values['base-url']?.trim().replace(/\/+$/, '')
  if (!version || !dir || !baseUrl) {
    console.error('--version, --dir, and --base-url are required.')
    usage()
    process.exitCode = 1
    return
  }

  const releaseDir = path.resolve(dir)
  const outDir = path.resolve(values.out ?? releaseDir)
  mkdirSync(outDir, { recursive: true })

  const entries = readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !shouldSkipFile(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))

  if (entries.length === 0) {
    throw new Error(`No release artifacts found in ${releaseDir}`)
  }

  const artifacts = []
  const platformMap = new Map()

  for (const filename of entries) {
    const fullPath = path.join(releaseDir, filename)
    const size = statSync(fullPath).size
    const sha256 = await sha256File(fullPath)
    const target = detectTarget(filename)
    const kind = detectKind(filename)
    const url = `${baseUrl}/${encodeURIComponent(filename)}`

    const record = {
      filename,
      target: target ?? 'unknown',
      kind,
      url,
      sha256,
      size,
    }
    artifacts.push(record)

    if (target) {
      if (!platformMap.has(target)) {
        platformMap.set(target, { runtime: null, installers: [] })
      }
      const bucket = platformMap.get(target)
      if (kind === 'runtime') {
        bucket.runtime = { filename, url, sha256, size }
      } else {
        bucket.installers.push({ kind, filename, url, sha256, size })
      }
    }
  }

  const platforms = {}
  for (const target of [...platformMap.keys()].sort((a, b) => a.localeCompare(b))) {
    const bucket = platformMap.get(target)
    const entry = {}
    if (bucket.runtime) entry.runtime = bucket.runtime
    if (bucket.installers.length > 0) entry.installers = bucket.installers
    platforms[target] = entry
  }

  const publishedAt = new Date().toISOString()
  const changelog = values.changelog?.trim() ?? ''

  const manifest = {
    schemaVersion: 1,
    version,
    publishedAt,
    releasedAt: publishedAt,
    ...(changelog ? { changelog } : {}),
    ...(values['release-notes'] ? { releaseNotesUrl: values['release-notes'].trim() } : {}),
    platforms,
    artifacts,
  }

  const manifestBytes = Buffer.from(canonicalJson(manifest), 'utf8')
  const manifestPath = path.join(outDir, 'manifest.json')
  writeFileSync(manifestPath, manifestBytes)
  console.log(`Wrote ${manifestPath} (${artifacts.length} artifacts)`)

  const keyEnvName = values['private-key-env'] ?? 'SQUIRMY_UPDATE_SIGNING_KEY'
  const rawPrivateKey = values['private-key'] ?? process.env[keyEnvName]
  if (!rawPrivateKey || !rawPrivateKey.trim()) {
    if (values['allow-unsigned']) {
      console.warn(`Warning: ${keyEnvName} is not set; skipping manifest.json.sig (--allow-unsigned).`)
      return
    }
    throw new Error(`Signing key not provided (set ${keyEnvName} or pass --private-key / --allow-unsigned).`)
  }

  const keyObj = parsePrivateKey(rawPrivateKey)
  const signature = sign(null, manifestBytes, keyObj)
  const sigPath = path.join(outDir, 'manifest.json.sig')
  writeFileSync(sigPath, `${signature.toString('base64')}\n`, 'utf8')
  console.log(`Signed ${sigPath}`)

  // Also emit a SignedEnvelope compatible with apps/tray/internal/updater (GOOS-GOARCH keys).
  const envelopePlatforms = {}
  for (const [target, bucket] of Object.entries(platforms)) {
    const goKey = GO_PLATFORM_KEY[target] ?? target
    const runtimeAsset = bucket.runtime
    if (runtimeAsset) {
      envelopePlatforms[goKey] = {
        url: runtimeAsset.url,
        sha256: runtimeAsset.sha256,
        size: runtimeAsset.size,
      }
    }
  }
  const envelopePayload = JSON.stringify({
    version,
    releasedAt: publishedAt,
    changelog,
    platforms: envelopePlatforms,
  })
  const envelopeSig = sign(null, Buffer.from(envelopePayload, 'utf8'), keyObj).toString('base64')
  const envelopeJson = `{\n  "payload": ${envelopePayload},\n  "signature": ${JSON.stringify(envelopeSig)}\n}\n`
  const envelopePath = path.join(outDir, 'manifest-envelope.json')
  writeFileSync(envelopePath, envelopeJson, 'utf8')
  console.log(`Signed ${envelopePath}`)
}

function verifyManifest(values) {
  const manifestPath = path.resolve(
    values.manifest ?? (values.dir ? path.join(values.dir, 'manifest.json') : 'manifest.json'),
  )
  const sigPath = path.resolve(values.signature ?? `${manifestPath}.sig`)

  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest file not found: ${manifestPath}`)
  }
  if (!existsSync(sigPath)) {
    throw new Error(`Signature file not found: ${sigPath}`)
  }

  const pubKeyEnv = values['public-key-env'] ?? 'SQUIRMY_UPDATE_PUBLIC_KEY'
  const rawPublicKey = values['public-key'] ?? process.env[pubKeyEnv]
  if (!rawPublicKey || !rawPublicKey.trim()) {
    throw new Error(`Public key not provided (pass --public-key or set ${pubKeyEnv}).`)
  }

  const manifestBytes = readFileSync(manifestPath)
  const sigBase64 = readFileSync(sigPath, 'utf8').trim()
  const sigBytes = Buffer.from(sigBase64, 'base64')
  const pubKeyObj = parsePublicKey(rawPublicKey)

  const ok = verify(null, manifestBytes, pubKeyObj, sigBytes)
  if (!ok) {
    throw new Error(`Signature verification FAILED for ${manifestPath}`)
  }
  console.log(`Verified ${manifestPath} against ${sigPath} (Ed25519 signature valid)`)
}

async function main() {
  const { values } = parseArgs({
    options: {
      'generate-keypair': { type: 'boolean', default: false },
      verify: { type: 'boolean', default: false },
      version: { type: 'string' },
      dir: { type: 'string' },
      out: { type: 'string' },
      'base-url': { type: 'string' },
      'release-notes': { type: 'string' },
      changelog: { type: 'string' },
      'private-key': { type: 'string' },
      'private-key-env': { type: 'string' },
      'public-key': { type: 'string' },
      'public-key-env': { type: 'string' },
      manifest: { type: 'string' },
      signature: { type: 'string' },
      'allow-unsigned': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  })

  if (values.help) {
    usage()
    return
  }

  if (values['generate-keypair']) {
    generateKeypair()
    return
  }

  if (values.verify) {
    verifyManifest(values)
    return
  }

  await generateAndSign(values)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
