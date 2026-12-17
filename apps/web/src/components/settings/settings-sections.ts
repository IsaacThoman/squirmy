export const SETTINGS_SECTIONS = ['playback', 'library', 'downloads', 'appearance', 'account', 'security', 'app-passwords', 'share-links', 'scrobbling', 'history', 'webhooks', 'about'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export function isSettingsSection(value: string | null | undefined): value is SettingsSection {
  return SETTINGS_SECTIONS.includes(value as SettingsSection)
}
