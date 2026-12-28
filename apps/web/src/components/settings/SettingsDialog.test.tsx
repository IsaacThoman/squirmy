import { ApiError } from '@squirmy/client-core'
import type { ScrobbleService, ScrobblingStatus } from '@squirmy/contracts'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountSecurity, appPasswords, authSessions, currentUser, historyImport, shareLinks, userSettings, users } from '@/fixtures/server'
import { APPEARANCE_STORAGE_KEY, setAppearanceMode, setBackgroundColor, setColorTheme, setOverrideBackdrop } from '@/lib/appearance'
import { colorThemeStylesheet, findColorTheme } from '@/lib/color-themes'
import { modKey } from '@/lib/platform'
import { AUDIO_STORAGE_KEY, readOutputKey, reloadAudioSettings, type AudioSettings } from '@/player/audio-settings'
import { installBridge } from '@/test/desktop'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { SettingsDialog, type SettingsDialogProps } from './SettingsDialog'

const listenBrainz: ScrobbleService = {
  target: 'listenbrainz', available: true, connected: true, account: 'alex', enabled: true, needsAttention: false, lastError: null,
  connectedAt: '2026-11-02T09:12:00.000Z', pending: 2, failed: 0,
}
const lastFm: ScrobbleService = {
  target: 'lastfm', available: false, connected: false, account: null, enabled: false, needsAttention: false, lastError: null, connectedAt: null, pending: 0, failed: 0,
}
const scrobbling = (...services: ScrobbleService[]): ScrobblingStatus => ({ services })

function props() {
  return {
    open: true,
    onOpenChange: vi.fn<SettingsDialogProps['onOpenChange']>(),
    section: 'playback',
    onSectionChange: vi.fn<SettingsDialogProps['onSectionChange']>(),
    user: currentUser,
    serverName: 'Basement',
    version: '1.4.2',
    settings: userSettings,
    onSettingsChange: vi.fn<SettingsDialogProps['onSettingsChange']>(),
    deviceName: 'Firefox on macOS',
    defaultDeviceName: 'Firefox on macOS',
    onDeviceNameChange: vi.fn<SettingsDialogProps['onDeviceNameChange']>(),
    scrobbling: scrobbling(listenBrainz, lastFm),
    onConnectListenBrainz: vi.fn<SettingsDialogProps['onConnectListenBrainz']>(async () => {}),
    onConnectLastFm: vi.fn<SettingsDialogProps['onConnectLastFm']>(),
    onDisconnect: vi.fn<SettingsDialogProps['onDisconnect']>(async () => {}),
    appPasswords,
    onCreateAppPassword: vi.fn<SettingsDialogProps['onCreateAppPassword']>(async request => ({ ...appPasswords[0], name: request.name, secret: 'sq-secret' })),
    onRevokeAppPassword: vi.fn<SettingsDialogProps['onRevokeAppPassword']>(async () => {}),
    shareLinks,
    sharingEnabled: true,
    onRevokeShareLink: vi.fn<SettingsDialogProps['onRevokeShareLink']>(async () => {}),
    onChangePassword: vi.fn<SettingsDialogProps['onChangePassword']>(async () => {}),
    onLogout: vi.fn<SettingsDialogProps['onLogout']>(),
    security: {
      security: accountSecurity,
      sessions: authSessions,
      onStartTwoFactor: vi.fn(async () => ({ secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/x', qrCode: 'data:image/svg+xml;base64,PHN2Zy8+' })),
      onEnableTwoFactor: vi.fn(async () => ({ recoveryCodes: ['abcde-fghjk', 'mnpqr-stuvw'] })),
      onDisableTwoFactor: vi.fn(async () => {}),
      onRegenerateRecoveryCodes: vi.fn(async () => ({ recoveryCodes: ['zzzzz-yyyyy'] })),
      onRevokeSession: vi.fn(async () => {}),
      onRevokeOtherSessions: vi.fn(async () => {}),
      passkeys: { server: true, browser: true },
      defaultPasskeyName: 'Firefox on macOS',
      onAddPasskey: vi.fn(async () => {}),
      onRenamePasskey: vi.fn(async () => {}),
      onDeletePasskey: vi.fn(async () => {}),
      sso: { name: 'Authelia' } as { name: string } | null,
      onLinkSso: vi.fn(async () => {}),
      onUnlinkSso: vi.fn(async () => {}),
    },
  } satisfies SettingsDialogProps
}

/** Holds the open section, as the shell does. */
function Harness({ section: initial, onSectionChange, ...rest }: SettingsDialogProps) {
  const [section, setSection] = useState(initial)
  return (
    <SettingsDialog
      {...rest}
      section={section}
      onSectionChange={next => {
        onSectionChange(next)
        setSection(next)
      }}
    />
  )
}

function renderSettings(overrides: Partial<SettingsDialogProps> = {}) {
  const given = props()
  renderWithApp(<Harness {...given} {...overrides} />)
  return given
}

const settings = () => screen.getByRole('dialog', { name: 'Settings' })
const sections = () => within(within(settings()).getByRole('navigation', { name: 'Settings sections' }))
/** The open section's title; the dialog's own title is a heading of the same level. */
const panelTitles = () => within(settings()).getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)

afterEach(() => {
  setAppearanceMode('system')
  setColorTheme('pulpo')
  setBackgroundColor('default')
  setOverrideBackdrop(false)
  localStorage.clear()
  reloadAudioSettings()
})

describe('desktop settings copy', () => {
  afterEach(() => { delete window.squirmyDesktop })

  it('describes playback and appearance choices on this computer', async () => {
    installBridge('darwin')
    renderSettings({ choosesOutput: true })
    expect(screen.getByLabelText('This computer’s name')).toBeVisible()
    expect(settings()).toHaveTextContent('Kept on this computer.')
    expect(settings()).toHaveTextContent('Squirmy remembers your choice for each output.')
    expect(settings()).not.toHaveTextContent(/browser|this tab/i)
    await userEvent.click(sections().getByRole('button', { name: 'Appearance' }))
    expect(settings()).toHaveTextContent('Your choice is kept on this computer.')
  })

  it('labels the current session without renaming a remote browser', () => {
    installBridge('darwin')
    const current = { ...authSessions[0]!, clientKind: 'desktop' as const, deviceName: 'Squirmy on macOS' }
    renderSettings({ section: 'security', security: { ...props().security, sessions: [current, authSessions[2]!] } })
    const rows = within(screen.getByRole('list', { name: 'Signed-in devices' })).getAllByRole('listitem')
    expect(within(rows[0]!).getByText('This computer')).toBeVisible()
    expect(within(rows[1]!).getByText('Chrome on Windows')).toBeVisible()
  })
})

describe('SettingsDialog', () => {
  it('lists its sections and opens on the one it is given', () => {
    renderSettings()
    expect(sections().getAllByRole('button').map(button => button.textContent)).toEqual(['Playback', 'Library', 'Downloads', 'Appearance', 'Account', 'Security', 'App passwords', 'Share links', 'Scrobbling', 'Listening history', 'Webhooks', 'About'])
    expect(sections().getByRole('button', { name: 'Playback' })).toHaveAttribute('aria-current', 'page')
    expect(panelTitles()).toEqual(['Settings', 'Playback'])
  })

  it.each([
    ['Library', 'library'],
    ['Appearance', 'appearance'],
    ['Account', 'account'],
    ['Security', 'security'],
    ['Scrobbling', 'scrobbling'],
    ['Listening history', 'history'],
    ['App passwords', 'app-passwords'],
    ['Share links', 'share-links'],
    ['About', 'about'],
    ['Playback', 'playback'],
  ] as const)('switches to %s', async (name, id) => {
    const { onSectionChange } = renderSettings({ section: id === 'playback' ? 'about' : 'playback' })
    await userEvent.click(sections().getByRole('button', { name }))
    expect(onSectionChange).toHaveBeenCalledWith(id)
    expect(panelTitles()).toEqual(['Settings', name])
    expect(sections().getByRole('button', { name })).toHaveAttribute('aria-current', 'page')
    expect(sections().getAllByRole('button').filter(button => button.hasAttribute('aria-current'))).toHaveLength(1)
  })

  it('asks to close from its Close button', async () => {
    const { onOpenChange } = renderSettings()
    await userEvent.click(within(settings()).getByRole('button', { name: 'Close' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows nothing while closed', () => {
    renderSettings({ open: false })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  describe('Library', () => {
    it('switches all of the server’s music into the library, and links to Your uploads', async () => {
      const onOpenUploads = vi.fn()
      const { onSettingsChange } = renderSettings({ section: 'library', onOpenUploads })
      const toggle = within(settings()).getByRole('switch', { name: 'Show all of this server’s music in your library' })
      expect(toggle).not.toBeChecked()
      await userEvent.click(toggle)
      expect(onSettingsChange).toHaveBeenCalledWith({ libraryIncludesServerMusic: true })
      await userEvent.click(within(settings()).getByRole('button', { name: 'Manage' }))
      expect(onOpenUploads).toHaveBeenCalled()
    })

    it('turns star ratings on, off by default so the heart stays the one control', async () => {
      const { onSettingsChange } = renderSettings({ section: 'library' })
      const toggle = within(settings()).getByRole('switch', { name: 'Show star ratings' })
      expect(toggle).not.toBeChecked()
      await userEvent.click(toggle)
      expect(onSettingsChange).toHaveBeenCalledWith({ showRatings: true })
    })

    it('leaves out Your uploads for someone who may not upload', () => {
      renderSettings({ section: 'library' })
      expect(within(settings()).queryByRole('button', { name: 'Manage' })).toBeNull()
    })

    it('turns explicit content off', async () => {
      const { onSettingsChange } = renderSettings({ section: 'library' })
      const toggle = within(settings()).getByRole('switch', { name: 'Allow explicit content' })
      expect(toggle).toBeChecked()
      await userEvent.click(toggle)
      expect(onSettingsChange).toHaveBeenCalledWith({ allowExplicit: false })
    })

    it('says an admin turned explicit content off, and offers no way back', async () => {
      const { onSettingsChange } = renderSettings({ section: 'library', user: { ...currentUser, explicitRestricted: true, allowsExplicit: false } })
      const toggle = within(settings()).getByRole('switch', { name: 'Allow explicit content' })
      expect(toggle).not.toBeChecked()
      expect(toggle).toBeDisabled()
      expect(within(settings()).getByText(/An admin turned explicit content off for your account/)).toBeInTheDocument()
      await userEvent.click(toggle)
      expect(onSettingsChange).not.toHaveBeenCalled()
    })
  })

  describe('Admin panel', () => {
    it('is offered to admins and takes them there', async () => {
      const onOpenAdmin = vi.fn()
      renderSettings({ onOpenAdmin })
      await userEvent.click(within(settings()).getByRole('button', { name: 'Admin panel' }))
      expect(onOpenAdmin).toHaveBeenCalledTimes(1)
    })

    it('is not offered to anyone else', () => {
      renderSettings({ user: users[1] })
      expect(within(settings()).queryByRole('button', { name: 'Admin panel' })).not.toBeInTheDocument()
    })
  })

  describe('Playback', () => {
    it('defaults adaptive quality on and saves an opt-out to the account', async () => {
      const { api, services } = fakeServices()
      renderWithApp(<Harness {...props()} />, '/', services)
      const toggle = await screen.findByRole('switch', { name: 'Adaptive quality' })
      expect(toggle).toBeChecked()
      await userEvent.click(toggle)
      expect(api.userdata.updateSettings).toHaveBeenCalledWith({ adaptiveQuality: false })
      await waitFor(() => expect(toggle).not.toBeChecked())
    })

    it('shows the user’s settings', () => {
      renderSettings()
      expect(screen.getByRole('combobox', { name: 'Volume normalization' })).toHaveTextContent('Automatic')
      expect(screen.getByRole('combobox', { name: 'Target loudness' })).toHaveTextContent('Standard (−18 LUFS)')
      const formats = within(screen.getByRole('list', { name: 'Audio format' }))
      expect(formats.getAllByRole('listitem').map(item => item.querySelector('.font-medium.leading-tight')?.textContent)).toEqual([
        'Lossy', 'Dolby Atmos', 'Lossless', 'Hi-Res Lossless',
      ])
      expect(formats.getByRole('switch', { name: 'Acquire Lossy on demand' })).toBeChecked()
      expect(formats.getByRole('switch', { name: 'Acquire Dolby Atmos on demand' })).toBeChecked()
      expect(formats.getByRole('switch', { name: 'Acquire Lossless on demand' })).not.toBeChecked()
      expect(formats.getByRole('switch', { name: 'Acquire Hi-Res Lossless on demand' })).not.toBeChecked()
      expect(screen.getByRole('combobox', { name: 'Streaming quality' })).toHaveTextContent('Original')
      expect(screen.getByRole('combobox', { name: 'Cellular quality' })).toHaveTextContent('High')
    })

    it.each([
      ['Volume normalization', ['Automatic', 'Per song', 'Per album', 'Off'], 'Per album', { normalization: 'album' }],
      ['Target loudness', ['Loud (−14 LUFS)', 'Medium (−16 LUFS)', 'Standard (−18 LUFS)', 'Quiet (−23 LUFS)'], 'Loud (−14 LUFS)', { normalizationTarget: -14 }],
      ['Streaming quality', ['Original', 'High', 'Data saver'], 'Data saver', { qualityWifi: 'data_saver' }],
      ['Cellular quality', ['Original', 'High', 'Data saver'], 'Original', { qualityCellular: 'original' }],
    ] as const)('sends a new choice of %s', async (name, choices, choice, patch) => {
      const { onSettingsChange } = renderSettings()
      await userEvent.click(screen.getByRole('combobox', { name }))
      expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual(choices)
      await userEvent.click(screen.getByRole('option', { name: choice }))
      expect(onSettingsChange).toHaveBeenCalledTimes(1)
      expect(onSettingsChange).toHaveBeenCalledWith(patch)
    })

    it('reorders audio formats and toggles per-format on-demand acquisition', async () => {
      const { onSettingsChange } = renderSettings()
      const list = within(screen.getByRole('list', { name: 'Audio format' }))
      expect(list.getByRole('button', { name: 'Move Lossy up' })).toBeDisabled()
      expect(list.getByRole('button', { name: 'Move Hi-Res Lossless down' })).toBeDisabled()

      await userEvent.click(list.getByRole('button', { name: 'Move Dolby Atmos up' }))
      expect(onSettingsChange).toHaveBeenLastCalledWith({
        audioFormats: [
          { tier: 'dolby_atmos', acquireOnDemand: true },
          { tier: 'lossy', acquireOnDemand: true },
          { tier: 'lossless', acquireOnDemand: false },
          { tier: 'hi_res_lossless', acquireOnDemand: false },
        ],
      })

      await userEvent.click(list.getByRole('switch', { name: 'Acquire Lossless on demand' }))
      expect(onSettingsChange).toHaveBeenLastCalledWith({
        audioFormats: [
          { tier: 'lossy', acquireOnDemand: true },
          { tier: 'dolby_atmos', acquireOnDemand: true },
          { tier: 'lossless', acquireOnDemand: true },
          { tier: 'hi_res_lossless', acquireOnDemand: false },
        ],
      })
    })

    it('shows the settings as they are saved', () => {
      const customFormats = [
        { tier: 'dolby_atmos' as const, acquireOnDemand: true },
        { tier: 'lossy' as const, acquireOnDemand: true },
        { tier: 'lossless' as const, acquireOnDemand: false },
        { tier: 'hi_res_lossless' as const, acquireOnDemand: false },
      ]
      renderSettings({ settings: { ...userSettings, normalization: 'off', audioFormats: customFormats, qualityWifi: 'high', qualityCellular: 'data_saver' } })
      expect(screen.getByRole('combobox', { name: 'Volume normalization' })).toHaveTextContent('Off')
      const list = within(screen.getByRole('list', { name: 'Audio format' }))
      expect(list.getAllByRole('listitem').map(item => item.querySelector('.font-medium.leading-tight')?.textContent)).toEqual([
        'Dolby Atmos', 'Lossy', 'Lossless', 'Hi-Res Lossless',
      ])
      expect(list.getByRole('switch', { name: 'Acquire Dolby Atmos on demand' })).toBeChecked()
      expect(list.getByRole('switch', { name: 'Acquire Lossless on demand' })).not.toBeChecked()
      // With normalization off there is nothing to aim at.
      expect(screen.queryByRole('combobox', { name: 'Target loudness' })).not.toBeInTheDocument()
      expect(screen.getByRole('combobox', { name: 'Streaming quality' })).toHaveTextContent('High')
      expect(screen.getByRole('combobox', { name: 'Cellular quality' })).toHaveTextContent('Data saver')
    })

    it('holds the choices back until the settings have loaded', () => {
      renderSettings({ settings: undefined })
      expect(screen.queryByRole('combobox', { name: 'Volume normalization' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: 'Streaming quality' })).not.toBeInTheDocument()
      // This browser's own settings are not the server's.
      expect(screen.getByRole('combobox', { name: 'Equalizer' })).toBeInTheDocument()
      expect(screen.getByRole('textbox', { name: 'This browser’s name' })).toBeInTheDocument()
    })

    it('says whether quiet songs are turned up, which takes this browser\'s limiter', () => {
      renderSettings()
      expect(screen.getByText(/never turns quiet ones up/)).toBeInTheDocument()
      renderSettings({ boosts: true })
      expect(screen.getByText(/Quiet songs are turned up to it, with a limiter/)).toBeInTheDocument()
    })

    it('crossfades songs over the time chosen, kept in this browser', async () => {
      renderSettings()
      const crossfade = screen.getByRole('combobox', { name: 'Crossfade' })
      expect(crossfade).toHaveTextContent('Off')
      await userEvent.click(crossfade)
      expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual(['Off', ...[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(seconds => `${seconds} seconds`)])
      await userEvent.click(screen.getByRole('option', { name: '6 seconds' }))
      expect(JSON.parse(localStorage.getItem(AUDIO_STORAGE_KEY)!).crossfadeSeconds).toBe(6)
      expect(crossfade).toHaveTextContent('6 seconds')
    })

    it('offers Smart transitions with a crossfade on, off until it is turned on', async () => {
      renderSettings()
      expect(screen.queryByRole('switch', { name: 'Smart transitions' })).toBeNull()
      await userEvent.click(screen.getByRole('combobox', { name: 'Crossfade' }))
      await userEvent.click(await screen.findByRole('option', { name: '6 seconds' }))
      const smart = screen.getByRole('switch', { name: 'Smart transitions' })
      expect(smart).not.toBeChecked()
      await userEvent.click(smart)
      expect(smart).toBeChecked()
      expect(JSON.parse(localStorage.getItem(AUDIO_STORAGE_KEY)!).smartTransitions).toBe(true)
    })

    describe('equalizer', () => {
      const stored = () => (JSON.parse(localStorage.getItem(AUDIO_STORAGE_KEY) ?? 'null') as AudioSettings | null)?.equalizers[readOutputKey(currentUser.id, '')]?.local
      const bands = () => screen.queryAllByRole('slider')

      it('is off until a preset is chosen, and keeps the choice in this browser', async () => {
        renderSettings()
        const equalizer = screen.getByRole('combobox', { name: 'Equalizer' })
        expect(equalizer).toHaveTextContent('Off')
        expect(bands()).toEqual([])
        await userEvent.click(equalizer)
        expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual(['Off', 'Bass boost', 'Bass reducer', 'Treble boost', 'Vocal', 'Late night', 'Custom'])
        await userEvent.click(screen.getByRole('option', { name: 'Bass boost' }))
        expect(stored()?.preset).toBe('bassBoost')
        expect(bands().map(band => band.getAttribute('aria-label'))).toEqual(['31 Hz', '62 Hz', '125 Hz', '250 Hz', '500 Hz', '1 kHz', '2 kHz', '4 kHz', '8 kHz', '16 kHz'])
        expect(bands()[0]).toHaveAttribute('aria-valuetext', '+6 dB')
      })

      it('makes a moved band of a preset the user\'s own', async () => {
        localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify({ equalizer: { preset: 'treble', custom: Array(10).fill(0) } }))
        reloadAudioSettings()
        renderSettings()
        const lowest = screen.getByRole('slider', { name: '31 Hz' })
        lowest.focus()
        await userEvent.keyboard('{ArrowUp}{ArrowUp}')
        expect(stored()).toMatchObject({ preset: 'custom', custom: [1, 0, 0, 0, 0, 0.5, 1.5, 3, 4.5, 6] })
        expect(screen.getByRole('combobox', { name: 'Equalizer' })).toHaveTextContent('Custom')
        expect(lowest).toHaveAttribute('aria-valuetext', '+1 dB')
      })
    })

    describe('output device', () => {
      const device = (deviceId: string, label: string, kind: MediaDeviceKind = 'audiooutput') => ({ deviceId, label, kind, groupId: '' }) as MediaDeviceInfo
      function chromium(devices: MediaDeviceInfo[][], getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }))) {
        const enumerateDevices = vi.fn(async () => devices.length > 1 ? devices.shift()! : devices[0]!)
        Object.defineProperty(navigator, 'mediaDevices', { value: { enumerateDevices, getUserMedia, addEventListener() {}, removeEventListener() {} }, configurable: true })
        return { getUserMedia }
      }
      afterEach(() => { Reflect.deleteProperty(navigator, 'mediaDevices') })

      it('is not offered where the browser cannot choose one', () => {
        chromium([[device('dac', 'USB DAC')]])
        renderSettings()
        expect(screen.queryByText('Output')).not.toBeInTheDocument()
      })

      it('lists the outputs the browser names and keeps the choice in this browser', async () => {
        chromium([[device('default', 'Default - Speakers'), device('mic', 'Microphone', 'audioinput'), device('dac', 'USB DAC'), device('phones', 'Headphones')]])
        renderSettings({ choosesOutput: true })
        const output = await screen.findByRole('combobox', { name: 'Output' })
        expect(output).toHaveTextContent('System default')
        await userEvent.click(output)
        expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual(['System default', 'USB DAC', 'Headphones'])
        await userEvent.click(screen.getByRole('option', { name: 'USB DAC' }))
        expect(JSON.parse(localStorage.getItem(AUDIO_STORAGE_KEY)!).outputDevice).toBe('dac')
      })

      it('asks for the permission the browser names its outputs behind, and lets the microphone go at once', async () => {
        const stop = vi.fn()
        const { getUserMedia } = chromium([[device('', '')], [device('dac', 'USB DAC')]], vi.fn(async () => ({ getTracks: () => [{ stop }] })))
        renderSettings({ choosesOutput: true })
        expect(await screen.findByText(/only to sites that may use the microphone/)).toBeInTheDocument()
        await userEvent.click(screen.getByRole('button', { name: 'Choose a device' }))
        expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
        expect(stop).toHaveBeenCalled()
        expect(await screen.findByRole('combobox', { name: 'Output' })).toHaveTextContent('System default')
      })
    })

    it('names this browser on Enter', async () => {
      const { onDeviceNameChange } = renderSettings()
      const field = screen.getByRole('textbox', { name: 'This browser’s name' })
      expect(field).toHaveValue('')
      expect(field).toHaveAttribute('placeholder', 'Firefox on macOS')
      await userEvent.type(field, '  Kitchen laptop {Enter}')
      expect(onDeviceNameChange).toHaveBeenCalledTimes(1)
      expect(onDeviceNameChange).toHaveBeenCalledWith('Kitchen laptop')
      // The field shows the name; "Saved" beside it says it reached the device lists.
      expect(screen.getByText('Saved').closest('[role="status"]')).not.toBeNull()
    })

    it('says under the playback settings when the server refused a change', () => {
      renderSettings({ errors: { playback: 'Couldn’t save that change. The server is busy.' } })
      expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save that change. The server is busy.')
    })

    it('goes back to the browser’s own name when the field is emptied and left', async () => {
      const { onDeviceNameChange } = renderSettings({ deviceName: 'Kitchen laptop' })
      const field = screen.getByRole('textbox', { name: 'This browser’s name' })
      expect(field).toHaveValue('Kitchen laptop')
      await userEvent.clear(field)
      await userEvent.tab()
      expect(onDeviceNameChange).toHaveBeenCalledWith(null)
    })

    it('does not rename the browser when the name is left as it was', async () => {
      const { onDeviceNameChange } = renderSettings({ deviceName: 'Kitchen laptop' })
      await userEvent.click(screen.getByRole('textbox', { name: 'This browser’s name' }))
      await userEvent.tab()
      expect(onDeviceNameChange).not.toHaveBeenCalled()
    })
  })

  describe('Appearance', () => {
    const root = document.documentElement
    const themeStyle = () => document.getElementById('squirmy-color-theme')
    const saved = () => JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? '{}') as unknown
    const mode = (name: string) => within(screen.getByRole('group', { name: 'Theme' })).getByRole('button', { name })
    const theme = (name: string) => within(screen.getByRole('group', { name: 'Color theme' })).getByRole('button', { name })

    it('starts on System and the Pulpo theme', () => {
      renderSettings({ section: 'appearance' })
      expect(within(screen.getByRole('group', { name: 'Theme' })).getAllByRole('button').map(button => button.textContent)).toEqual(['Light', 'Dark', 'System'])
      expect(mode('System')).toHaveAttribute('aria-pressed', 'true')
      expect(within(screen.getByRole('group', { name: 'Color theme' })).getAllByRole('button').map(button => button.textContent)).toEqual(['Pulpo', 'Squirmy', 'Ocean', 'Forest', 'Ember'])
      expect(theme('Pulpo')).toHaveAttribute('aria-pressed', 'true')
      expect(theme('Ocean')).toHaveAttribute('aria-pressed', 'false')
    })

    it('switches between dark and light', async () => {
      renderSettings({ section: 'appearance' })
      await userEvent.click(mode('Dark'))
      expect(root).toHaveClass('dark')
      expect(mode('Dark')).toHaveAttribute('aria-pressed', 'true')
      expect(mode('System')).toHaveAttribute('aria-pressed', 'false')
      expect(saved()).toMatchObject({ mode: 'dark', theme: 'pulpo' })

      await userEvent.click(mode('Light'))
      expect(root).not.toHaveClass('dark')
      expect(mode('Light')).toHaveAttribute('aria-pressed', 'true')
      expect(mode('Dark')).toHaveAttribute('aria-pressed', 'false')
      expect(saved()).toMatchObject({ mode: 'light', theme: 'pulpo' })
    })

    it('changes the color theme, and goes back to the default one', async () => {
      renderSettings({ section: 'appearance' })
      await userEvent.click(theme('Ocean'))
      expect(themeStyle()).toHaveTextContent(colorThemeStylesheet(findColorTheme('ocean')), { normalizeWhitespace: false })
      expect(theme('Ocean')).toHaveAttribute('aria-pressed', 'true')
      expect(theme('Pulpo')).toHaveAttribute('aria-pressed', 'false')
      expect(saved()).toMatchObject({ mode: 'system', theme: 'ocean' })

      await userEvent.click(theme('Pulpo'))
      expect(themeStyle()).not.toBeInTheDocument()
      expect(theme('Pulpo')).toHaveAttribute('aria-pressed', 'true')
    })

    it('keeps the color theme when the mode changes', async () => {
      renderSettings({ section: 'appearance' })
      await userEvent.click(theme('Ember'))
      await userEvent.click(mode('Dark'))
      expect(root).toHaveClass('dark')
      expect(theme('Ember')).toHaveAttribute('aria-pressed', 'true')
      expect(saved()).toMatchObject({ mode: 'dark', theme: 'ember' })
    })

    it('customizes the app background color with presets or hex and toggles blur overrides', async () => {
      renderSettings({ section: 'appearance' })
      const bgGroup = within(screen.getByRole('group', { name: 'Background color' }))
      expect(bgGroup.getByRole('button', { name: 'Default' })).toHaveAttribute('aria-pressed', 'true')

      await userEvent.click(bgGroup.getByRole('button', { name: 'Midnight' }))
      expect(bgGroup.getByRole('button', { name: 'Midnight' })).toHaveAttribute('aria-pressed', 'true')
      expect(themeStyle()).toHaveTextContent(colorThemeStylesheet(findColorTheme('pulpo'), 'midnight'), { normalizeWhitespace: false })
      expect(saved()).toMatchObject({ background: 'midnight' })

      const hexField = screen.getByLabelText('Custom background hex')
      await userEvent.clear(hexField)
      await userEvent.type(hexField, '#1a1026')
      expect(saved()).toMatchObject({ background: '#1a1026' })

      const override = screen.getByRole('switch', { name: 'Override background blurs' })
      expect(override).not.toBeChecked()
      await userEvent.click(override)
      expect(override).toBeChecked()
      expect(saved()).toMatchObject({ background: '#1a1026', overrideBackdrop: true })

      await userEvent.click(screen.getByRole('button', { name: 'Reset' }))
      expect(bgGroup.getByRole('button', { name: 'Default' })).toHaveAttribute('aria-pressed', 'true')
    })
  })

  describe('Account', () => {
    it('says the password was changed, in place of what changing it does', () => {
      renderSettings({ section: 'account', passwordChanged: true })
      expect(screen.getByText('Password changed. Your other sessions were signed out.').closest('[role="status"]')).not.toBeNull()
      expect(screen.queryByText('Changing it signs you out everywhere else.')).toBeNull()
    })

    it('shows who is signed in and logs out', async () => {
      const { onLogout } = renderSettings({ section: 'account' })
      expect(screen.getByText('Alex Rivera')).toBeInTheDocument()
      expect(screen.getByText('Admin')).toBeInTheDocument()
      expect(screen.getByText(/^@alex · joined /)).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Log out' }))
      expect(onLogout).toHaveBeenCalledTimes(1)
    })

    it('shows a member without a display name by their username, and offers no rename', () => {
      renderSettings({ section: 'account', user: users[2] })
      expect(screen.getByText('robin')).toBeInTheDocument()
      expect(screen.getByText('Member')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Edit name' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Change password' })).toBeInTheDocument()
    })

    it('renames where the server lets the user rename themselves', async () => {
      const onRename = vi.fn(async () => {})
      renderSettings({ section: 'account', onRename })
      await userEvent.click(screen.getByRole('button', { name: 'Edit name' }))
      const dialog = within(await screen.findByRole('dialog', { name: 'Your name' }))
      expect(dialog.getByLabelText('Display name')).toHaveValue('Alex Rivera')
      await userEvent.clear(dialog.getByLabelText('Display name'))
      await userEvent.type(dialog.getByLabelText('Display name'), 'Alex R.')
      await userEvent.click(dialog.getByRole('button', { name: 'Save' }))
      expect(onRename).toHaveBeenCalledWith('Alex R.')
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Your name' })).not.toBeInTheDocument())
    })

    it('goes back to the username when the name is emptied', async () => {
      const onRename = vi.fn(async () => {})
      renderSettings({ section: 'account', onRename })
      await userEvent.click(screen.getByRole('button', { name: 'Edit name' }))
      await userEvent.clear(await screen.findByLabelText('Display name'))
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(onRename).toHaveBeenCalledWith(null)
    })
  })

  describe('Security', () => {
    const security = (overrides: Partial<SettingsDialogProps['security']> = {}) => ({ ...props().security, ...overrides })

    it('turns two-factor on: password, then the QR code and a code, then the recovery codes', async () => {
      const given = security()
      renderSettings({ section: 'security', security: given })
      await userEvent.click(screen.getByRole('button', { name: 'Turn on' }))
      const dialog = await screen.findByRole('dialog', { name: 'Turn on two-factor authentication' })
      await userEvent.type(within(dialog).getByLabelText('Your password'), 'hunter22')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
      expect(given.onStartTwoFactor).toHaveBeenCalledWith({ currentPassword: 'hunter22' })

      const scan = await screen.findByRole('dialog', { name: 'Scan the code' })
      expect(within(scan).getByRole('img', { name: 'QR code for your authenticator app' })).toHaveAttribute('src', 'data:image/svg+xml;base64,PHN2Zy8+')
      expect(within(scan).getByLabelText('Setup key')).toHaveValue('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')
      await userEvent.type(within(scan).getByLabelText('Code from the app'), '123 456')
      await userEvent.click(within(scan).getByRole('button', { name: 'Turn on' }))
      expect(given.onEnableTwoFactor).toHaveBeenCalledWith({ code: '123456' })

      const saved = await screen.findByRole('dialog', { name: 'Save your recovery codes' })
      expect(within(within(saved).getByRole('list', { name: 'Recovery codes' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['abcde-fghjk', 'mnpqr-stuvw'])
    })

    it('says a wrong code under the field and stays on the step', async () => {
      const given = security({ onEnableTwoFactor: vi.fn(async () => { throw new ApiError(403, 'invalid_code', 'That code is not right.') }) })
      renderSettings({ section: 'security', security: given })
      await userEvent.click(screen.getByRole('button', { name: 'Turn on' }))
      await userEvent.type(within(await screen.findByRole('dialog')).getByLabelText('Your password'), 'hunter22')
      await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
      await userEvent.type(await screen.findByLabelText('Code from the app'), '000000')
      await userEvent.click(within(screen.getByRole('dialog', { name: 'Scan the code' })).getByRole('button', { name: 'Turn on' }))
      expect(await screen.findByText('That code is not right.')).toBeInTheDocument()
      expect(screen.getByRole('dialog', { name: 'Scan the code' })).toBeInTheDocument()
    })

    it('turns two-factor off with the password and a code', async () => {
      const given = security({ security: { hasPassword: true, twoFactor: { enabled: true, enabledAt: '2026-11-20T10:00:00.000Z', recoveryCodesRemaining: 7 }, passkeys: [], ssoIdentities: [] } })
      renderSettings({ section: 'security', security: given })
      expect(screen.getByText(/7 recovery codes left/)).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Turn off' }))
      const dialog = await screen.findByRole('dialog', { name: 'Turn off two-factor authentication?' })
      await userEvent.type(within(dialog).getByLabelText('Your password'), 'hunter22')
      await userEvent.type(within(dialog).getByLabelText('Code from your authenticator app, or a recovery code'), '654321')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }))
      expect(given.onDisableTwoFactor).toHaveBeenCalledWith({ currentPassword: 'hunter22', code: '654321' })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Turn off two-factor authentication?' })).toBeNull())
    })

    it('adds a passkey after the password, named after this browser', async () => {
      const given = security()
      renderSettings({ section: 'security', security: given })
      const list = screen.getByRole('list', { name: 'Passkeys' })
      expect(within(list).getByText('MacBook')).toBeInTheDocument()
      expect(within(list).getByText('Synced')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Add passkey' }))
      const dialog = await screen.findByRole('dialog', { name: 'Add a passkey' })
      expect(within(dialog).getByLabelText('Name')).toHaveValue('Firefox on macOS')
      await userEvent.type(within(dialog).getByLabelText('Your password'), 'hunter22')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
      expect(given.onAddPasskey).toHaveBeenCalledWith({ currentPassword: 'hunter22', name: 'Firefox on macOS' })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a passkey' })).toBeNull())
    })

    it('renames and removes a passkey', async () => {
      const given = security()
      renderSettings({ section: 'security', security: given })
      await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
      const rename = await screen.findByRole('dialog', { name: 'Rename passkey' })
      await userEvent.clear(within(rename).getByLabelText('Name'))
      await userEvent.type(within(rename).getByLabelText('Name'), 'Work laptop')
      await userEvent.click(within(rename).getByRole('button', { name: 'Save' }))
      expect(given.onRenamePasskey).toHaveBeenCalledWith(accountSecurity.passkeys[0]!.id, 'Work laptop')
      await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove “MacBook”?' })).getByRole('button', { name: 'Remove' }))
      expect(given.onDeletePasskey).toHaveBeenCalledWith(accountSecurity.passkeys[0]!.id)
    })

    it('says why passkeys cannot be added when the server has no https address', () => {
      renderSettings({ section: 'security', security: security({ passkeys: { server: false, browser: true } }) })
      expect(screen.getByText(/Ask whoever runs it to set PUBLIC_URL/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Add passkey' })).toBeNull()
    })

    it('connects single sign-on after the password, and disconnects it', async () => {
      const given = security()
      renderSettings({ section: 'security', security: given })
      await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
      const dialog = await screen.findByRole('dialog', { name: 'Connect Authelia' })
      await userEvent.type(within(dialog).getByLabelText('Your password'), 'hunter22')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
      expect(given.onLinkSso).toHaveBeenCalledWith({ currentPassword: 'hunter22' })
    })

    it('lists the connected provider account and says what the provider answered', async () => {
      const identity = { id: '00000000-0000-4000-8a00-000000000001', issuer: 'https://auth.example.com', email: 'alex@example.com', createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null }
      const given = security({ security: { ...accountSecurity, ssoIdentities: [identity] }, ssoNotice: 'sso_linked_elsewhere' })
      renderSettings({ section: 'security', security: given })
      expect(screen.getByRole('status')).toHaveTextContent('already connected to another account')
      expect(screen.getByText('alex@example.com')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Disconnect Authelia?' })).getByRole('button', { name: 'Disconnect' }))
      expect(given.onUnlinkSso).toHaveBeenCalledWith(identity.id)
    })

    it('adds a passkey without a password on an account that has none', async () => {
      const given = security({ security: { ...accountSecurity, hasPassword: false } })
      renderSettings({ section: 'security', security: given })
      expect(screen.getByText(/Your account has no password/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'Add passkey' }))
      const dialog = await screen.findByRole('dialog', { name: 'Add a passkey' })
      expect(within(dialog).queryByLabelText('Your password')).toBeNull()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
      expect(given.onAddPasskey).toHaveBeenCalledWith({ name: 'Firefox on macOS', currentPassword: undefined })
    })

    it('lists where the account is signed in and signs one out, or all the others', async () => {
      const given = security()
      renderSettings({ section: 'security', security: given })
      const list = screen.getByRole('list', { name: 'Signed-in devices' })
      const rows = within(list).getAllByRole('listitem')
      expect(rows.map(row => row.querySelector('.truncate')?.textContent)).toEqual(['Firefox on macOS', 'Alex’s iPhone', 'Chrome on Windows'])
      expect(within(rows[0]!).getByText('This browser')).toBeInTheDocument()
      expect(within(rows[0]!).queryByRole('button', { name: 'Sign out' })).toBeNull()
      expect(within(rows[1]!).getByText(/with a password and an authenticator code/)).toBeInTheDocument()

      await userEvent.click(within(rows[2]!).getByRole('button', { name: 'Sign out' }))
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Sign out Chrome on Windows?' })).getByRole('button', { name: 'Sign out' }))
      expect(given.onRevokeSession).toHaveBeenCalledWith(authSessions[2]!.id)

      await userEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
      expect(given.onRevokeOtherSessions).toHaveBeenCalledTimes(1)
    })
  })

  describe('Scrobbling', () => {
    it('keeps listening activity off by default and lets the user opt in', async () => {
      const { onSettingsChange } = renderSettings({ section: 'scrobbling' })
      const toggle = screen.getByRole('switch', { name: 'Share listening activity' })
      expect(toggle).not.toBeChecked()
      await userEvent.click(toggle)
      expect(onSettingsChange).toHaveBeenCalledWith({ shareActivity: true })
    })

    it('offers opt-in sharing for now playing', async () => {
      const { onSettingsChange } = renderSettings({ section: 'scrobbling' })
      const toggle = screen.getByRole('switch', { name: 'Share what I’m listening to with other users on this server' })
      expect(toggle).not.toBeChecked()
      await userEvent.click(toggle)
      expect(onSettingsChange).toHaveBeenCalledWith({ shareNowPlaying: true })
    })

    it('shows each service’s connection and switches one off', async () => {
      const { onSettingsChange } = renderSettings({ section: 'scrobbling' })
      expect(screen.getByText('Connected as alex · 2 waiting to be sent')).toBeInTheDocument()
      expect(screen.getByText('An admin of this server has to add a Last.fm API key first.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled()
      const toggle = screen.getByRole('switch', { name: 'Scrobble to ListenBrainz' })
      expect(toggle).toBeChecked()
      await userEvent.click(toggle)
      expect(onSettingsChange).toHaveBeenCalledWith({ scrobbleListenBrainz: false })
    })

    it('switches Last.fm on once it is connected', async () => {
      const { onSettingsChange } = renderSettings({ section: 'scrobbling', scrobbling: scrobbling({ ...lastFm, available: true, connected: true, account: 'alexr' }) })
      const toggle = screen.getByRole('switch', { name: 'Scrobble to Last.fm' })
      expect(toggle).not.toBeChecked()
      await userEvent.click(toggle)
      expect(onSettingsChange).toHaveBeenCalledWith({ scrobbleLastFm: true })
    })

    it('says at the top what Last.fm answered when it sent the browser back', () => {
      renderSettings({ section: 'scrobbling', lastFm: { message: 'That Last.fm link expired. Start connecting again.', ok: false } })
      expect(screen.getByText('That Last.fm link expired. Start connecting again.').closest('[role="status"]')).not.toBeNull()
    })

    it('says under the services when a switch was refused', () => {
      renderSettings({ section: 'scrobbling', errors: { scrobbling: 'Couldn’t save that change. The server is busy.' } })
      expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save that change. The server is busy.')
    })

    it('says in the confirmation why a disconnect was refused, and stays', async () => {
      const { onDisconnect } = renderSettings({ section: 'scrobbling' })
      onDisconnect.mockRejectedValueOnce(new ApiError(503, 'unavailable', 'The server is busy.'))
      await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
      const confirm = within(await screen.findByRole('dialog', { name: 'Disconnect ListenBrainz?' }))
      await userEvent.click(confirm.getByRole('button', { name: 'Disconnect' }))
      expect(await confirm.findByRole('alert')).toHaveTextContent('The server is busy.')
      expect(screen.getByRole('dialog', { name: 'Disconnect ListenBrainz?' })).toBeInTheDocument()
    })

    it('disconnects a service after asking', async () => {
      const { onDisconnect } = renderSettings({ section: 'scrobbling' })
      await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
      const confirm = within(await screen.findByRole('dialog', { name: 'Disconnect ListenBrainz?' }))
      expect(onDisconnect).not.toHaveBeenCalled()
      await userEvent.click(confirm.getByRole('button', { name: 'Disconnect' }))
      expect(onDisconnect).toHaveBeenCalledWith('listenbrainz')
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Disconnect ListenBrainz?' })).not.toBeInTheDocument())
    })

    it('connects ListenBrainz with a user token', async () => {
      const { onConnectListenBrainz } = renderSettings({ section: 'scrobbling', scrobbling: scrobbling({ ...listenBrainz, connected: false, account: null, enabled: false, pending: 0 }) })
      expect(screen.getByText('Connect with the user token from your ListenBrainz settings.')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
      const dialog = within(await screen.findByRole('dialog', { name: 'Connect ListenBrainz' }))
      expect(dialog.getByRole('button', { name: 'Connect' })).toBeDisabled()
      await userEvent.type(dialog.getByLabelText('User token'), 'a-user-token')
      await userEvent.click(dialog.getByRole('button', { name: 'Connect' }))
      expect(onConnectListenBrainz).toHaveBeenCalledWith('a-user-token')
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Connect ListenBrainz' })).not.toBeInTheDocument())
    })

    it('submits the selected ListenBrainz API URL and enables heart sync separately', async () => {
      const { onConnectListenBrainz, onSettingsChange } = renderSettings({ section: 'scrobbling' })
      const sync = screen.getByRole('switch', { name: 'Sync hearts with ListenBrainz' })
      expect(sync).not.toBeChecked()
      await userEvent.click(sync)
      expect(onSettingsChange).toHaveBeenCalledWith({ syncListenBrainzHearts: true })

      await userEvent.click(screen.getByRole('button', { name: 'Change connection' }))
      const dialog = within(await screen.findByRole('dialog', { name: 'Connect ListenBrainz' }))
      await userEvent.type(dialog.getByLabelText('User token'), 'service-token')
      await userEvent.type(dialog.getByLabelText('API URL (optional)'), 'https://listens.example.com/apis/listenbrainz/1/')
      await userEvent.click(dialog.getByRole('button', { name: 'Connect' }))
      expect(onConnectListenBrainz).toHaveBeenCalledWith('service-token', 'https://listens.example.com/apis/listenbrainz/1/')
    })

    it('sends the browser to Last.fm to connect', async () => {
      const { onConnectLastFm } = renderSettings({ section: 'scrobbling', scrobbling: scrobbling({ ...lastFm, available: true }) })
      expect(screen.getByText('Connect your Last.fm account.')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
      expect(onConnectLastFm).toHaveBeenCalledTimes(1)
    })

    it('says when a service stopped accepting the connection and offers to reconnect', async () => {
      const { onConnectLastFm } = renderSettings({ section: 'scrobbling', scrobbling: scrobbling({ ...lastFm, available: true, connected: true, account: 'alexr', needsAttention: true, failed: 3 }) })
      expect(screen.getByText(/Connected as alexr · 3 could not be sent/)).toBeInTheDocument()
      expect(screen.getByText('Last.fm no longer accepts this connection. Connect again to keep scrobbling.')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
      expect(onConnectLastFm).toHaveBeenCalledTimes(1)
    })

    it('holds the services back until their status has loaded', () => {
      renderSettings({ section: 'scrobbling', scrobbling: undefined })
      expect(screen.queryByRole('switch', { name: /Scrobble to/ })).not.toBeInTheDocument()
      expect(screen.getByRole('switch', { name: /Share what I’m listening to/ })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument()
    })
  })

  describe('Listening history', () => {
    it('lists recent imports and links each export format', async () => {
      renderSettings({ section: 'history' })
      const recent = within(await screen.findByRole('list', { name: 'Recent imports' }))
      expect(recent.getByRole('listitem')).toHaveTextContent('Last.fm')
      expect(recent.getByRole('listitem')).toHaveTextContent('1,200 rows processed · 1,100 matched · 90 unmatched · 10 duplicates')
      expect(screen.getByRole('link', { name: 'JSON' })).toHaveAttribute('href', '/api/v1/me/history/export?format=json')
      expect(screen.getByRole('link', { name: 'CSV' })).toHaveAttribute('href', '/api/v1/me/history/export?format=csv')
    })

    it('imports a file from the chosen source and lists the new job', async () => {
      const { api, services } = fakeServices()
      renderWithApp(<Harness {...props()} section="history" />, '/', services)
      const importButton = screen.getByRole('button', { name: 'Import' })
      expect(importButton).toBeDisabled()
      await userEvent.click(screen.getByRole('combobox', { name: 'Import source' }))
      await userEvent.click(await screen.findByRole('option', { name: 'Spotify' }))
      expect(screen.getByLabelText('History file')).toHaveAttribute('accept', '.json')
      const file = new File(['[]'], 'endsong_0.json', { type: 'application/json' })
      await userEvent.upload(screen.getByLabelText('History file'), file)
      // The server lists the new job first from then on.
      const queued = { ...historyImport, id: '00000000-0000-4000-8900-000000000002', source: 'spotify', status: 'queued', processed: 0, matched: 0, unmatched: 0, duplicates: 0 } as const
      api.userdata.importHistory.mockResolvedValueOnce(queued)
      api.userdata.historyImports.mockResolvedValue({ items: [queued, historyImport] })
      await userEvent.click(importButton)
      expect(api.userdata.importHistory).toHaveBeenCalledWith('spotify', { data: file, name: 'endsong_0.json' }, expect.anything())
      const recent = within(await screen.findByRole('list', { name: 'Recent imports' }))
      await waitFor(() => expect(recent.getAllByRole('listitem').map(item => item.textContent)).toEqual([expect.stringMatching(/^Spotifyqueued/), expect.stringMatching(/^Last\.fmcompleted/)]))
    })

    it('refuses a file over 128 MB before uploading it', async () => {
      const { api, services } = fakeServices()
      renderWithApp(<Harness {...props()} section="history" />, '/', services)
      const file = new File(['x'], 'listens.json')
      Object.defineProperty(file, 'size', { value: 129 * 1024 ** 2 })
      await userEvent.upload(screen.getByLabelText('History file'), file)
      expect(screen.getByRole('alert')).toHaveTextContent('Choose a file up to 128 MB.')
      expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled()
      expect(api.userdata.importHistory).not.toHaveBeenCalled()
    })
  })

  describe('Share links', () => {
    it('lists the user’s links with what each points at and how long it lasts', () => {
      renderSettings({ section: 'share-links' })
      const panel = settings()
      expect(within(panel).getByText('Blue Hour')).toBeInTheDocument()
      expect(within(panel).getByText(/^Playlist · Created .* · Never expires · Not opened yet$/)).toBeInTheDocument()
      expect(within(panel).getByText(/^Song · Mira Vale · Created .* · Expired .* · Opened 12 times/)).toBeInTheDocument()
      expect(within(panel).getByText('Expired')).toBeInTheDocument()
    })

    it('revokes a link after asking', async () => {
      const { onRevokeShareLink } = renderSettings({ section: 'share-links' })
      await userEvent.click(within(settings()).getAllByRole('button', { name: 'Revoke' })[0])
      const confirm = await screen.findByRole('dialog', { name: 'Revoke the link to “Blue Hour”?' })
      await userEvent.click(within(confirm).getByRole('button', { name: 'Revoke' }))
      expect(onRevokeShareLink).toHaveBeenCalledWith(shareLinks[0].id)
    })

    it('says when the server has sharing off, and when there are none', () => {
      renderSettings({ section: 'share-links', sharingEnabled: false, shareLinks: [] })
      expect(within(settings()).getByText('Sharing is off on this server')).toBeInTheDocument()
      expect(within(settings()).getByText('No share links')).toBeInTheDocument()
    })
  })

  describe('About', () => {
    it('shows the server’s name, its version and its address', () => {
      renderSettings({ section: 'about' })
      const facts = Object.fromEntries(screen.getAllByRole('term').map(term => [term.textContent, term.nextElementSibling?.textContent]))
      expect(facts).toMatchObject({ Server: 'Basement', Version: 'Squirmy 1.4.2', Address: window.location.origin })
    })

    it('lists the keyboard shortcuts', () => {
      renderSettings({ section: 'about' })
      const shortcuts = Object.fromEntries(screen.getAllByRole('term').map(term => [term.textContent, term.nextElementSibling?.textContent]))
      expect(screen.getByRole('heading', { level: 3, name: 'Keyboard shortcuts' })).toBeInTheDocument()
      expect(shortcuts).toMatchObject({ 'Search and commands': `${modKey}K`, 'All shortcuts': '?', 'Show or hide the sidebar': `${modKey}B`, Settings: `${modKey},`, 'Play or pause': 'Space' })
    })
  })
})
