import type { ForgeConfig } from '@electron-forge/shared-types'
import { MakerDMG } from '@electron-forge/maker-dmg'
import { MakerSquirrel, type MakerSquirrelConfig } from '@electron-forge/maker-squirrel'
import { MakerZIP } from '@electron-forge/maker-zip'
import { VitePlugin } from '@electron-forge/plugin-vite'
import { artifactSigningOptions } from './windows-sign'

const releaseBuild = process.env.SQUIRMY_DESKTOP_RELEASE === '1'
const macReleaseBuild = releaseBuild && process.platform === 'darwin'
const windowsReleaseBuild = releaseBuild && process.platform === 'win32'
const windowsSign = windowsReleaseBuild ? artifactSigningOptions() : undefined
const squirrelWindowsSign = windowsSign as unknown as MakerSquirrelConfig['windowsSign']

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for a desktop release build.`)
  return value
}

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    name: 'Squirmy',
    executableName: 'Squirmy',
    icon: process.platform === 'win32'
      ? 'assets/Squirmy.ico'
      : ['assets/Squirmy.icns', '../mobile/assets/Squirmy.icon'],
    extraResource: [
      'assets/tray-icon.ico',
      'assets/tray-icon.png',
      'assets/thumbar',
    ],
    ...(process.platform === 'darwin' ? {
      appBundleId: 'com.isaacthoman.squirmy.desktop',
      appCategoryType: 'public.app-category.music',
      extendInfo: {
        LSMinimumSystemVersion: '13.0',
        NSLocalNetworkUsageDescription: 'Squirmy searches your local network for Squirmy Servers.',
        NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
        CFBundleURLTypes: [{
          CFBundleURLName: 'Squirmy',
          CFBundleURLSchemes: ['squirmy'],
        }],
      },
    } : {}),
    ...(process.platform === 'win32' ? {
      win32metadata: {
        CompanyName: 'Isaac Thoman',
        FileDescription: 'Squirmy Desktop Client',
        ProductName: 'Squirmy',
        InternalName: 'Squirmy',
        OriginalFilename: 'Squirmy.exe',
      },
    } : {}),
    ...(macReleaseBuild ? {
      osxSign: {},
      osxNotarize: {
        appleApiKey: requiredEnvironment('APPLE_API_KEY_PATH'),
        appleApiKeyId: requiredEnvironment('APP_STORE_CONNECT_API_KEY_ID'),
        appleApiIssuer: requiredEnvironment('APP_STORE_CONNECT_API_ISSUER_ID'),
      },
    } : {}),
    ...(windowsSign ? { windowsSign } : {}),
  },
  makers: [
    new MakerZIP({}, ['darwin']),
    new MakerDMG({ icon: 'assets/Squirmy.icns' }, ['darwin']),
    new MakerSquirrel({
      name: 'Squirmy',
      authors: 'Isaac Thoman',
      owners: 'Isaac Thoman',
      description: 'Squirmy Desktop Client',
      setupExe: 'Setup.exe',
      setupIcon: 'assets/Squirmy.ico',
      // electron-winstaller resolves the CommonJS copy of @electron/windows-sign's
      // enum types, while Electron Packager resolves the ESM copy. The runtime
      // options are identical.
      ...(squirrelWindowsSign ? { windowsSign: squirrelWindowsSign } : {}),
    }, ['win32']),
  ],
  plugins: [new VitePlugin({
    build: [
      { entry: 'src/main.ts', config: 'vite.main.config.mjs', target: 'main' },
      { entry: 'src/preload.ts', config: 'vite.preload.config.mjs', target: 'preload' },
    ],
    renderer: [{ name: 'main_window', config: 'vite.renderer.config.mjs' }],
  })],
}

export default config
