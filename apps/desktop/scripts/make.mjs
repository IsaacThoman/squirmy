import { spawn } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const forge = path.resolve(import.meta.dirname, '../../../node_modules/@electron-forge/cli/dist/electron-forge.js')
const nodeMajor = Number(process.versions.node.split('.')[0])
const npmCli = process.env.npm_execpath

export function parseMakeOptions(argv, env = process.env) {
  const skipPrebuild = env.SQUIRMY_SKIP_DESKTOP_PREBUILD === '1' || argv.includes('--skip-prebuild')
  const forwarded = argv.filter((arg) => arg !== '--skip-prebuild')
  return { skipPrebuild, forwarded }
}

function run(command, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: path.resolve(import.meta.dirname, '..'),
      env,
      stdio: 'inherit',
    })
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if (signal) reject(new Error(`Command stopped with ${signal}.`))
      else resolve(code ?? 1)
    })
  })
}

function runNpm(args, env = process.env) {
  if (!npmCli) throw new Error('npm_execpath is required to build the desktop application.')
  return run(process.execPath, [npmCli, ...args], env)
}

async function main() {
  const rawArgs = process.argv.slice(2)
  const { skipPrebuild, forwarded } = parseMakeOptions(rawArgs)

  if (nodeMajor >= 26 && process.env.SQUIRMY_FORGE_NODE24 !== '1') {
    return runNpm(['exec', '--yes', '--package=node@24.23.0', '--', 'node', import.meta.filename, ...rawArgs], {
      ...process.env,
      SQUIRMY_FORGE_NODE24: '1',
    })
  }

  if (!skipPrebuild) {
    for (const workspace of ['@squirmy/contracts', '@squirmy/client-core']) {
      const buildCode = await runNpm(['run', 'build', '--workspace', workspace])
      if (buildCode !== 0) return buildCode
    }

    if (process.platform === 'darwin') {
      const rebuildCode = await runNpm(['rebuild', 'macos-alias', 'fs-xattr'])
      if (rebuildCode !== 0) return rebuildCode
    }
  }

  return run(process.execPath, [forge, 'make', ...forwarded])
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => {
    process.exitCode = code
  }).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
