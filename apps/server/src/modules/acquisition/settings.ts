/**
 * Where a provider's settings are kept. The provider declares fields in `capabilities` and
 * holds their values in memory only, so the server stores them on its row and sends them
 * again whenever the provider says it is not configured (client.ts). Values of `secret`
 * fields are encrypted apart from the rest and never leave the server except to the provider.
 */
import type { AcquisitionProviderSettings, ProviderCapabilities, ProviderSettingField, ProviderSettingValues } from '@squirmy/contracts'
import type { acquisitionProviders } from '../../database/schema.js'
import { decrypt, encrypt } from '../../lib/crypto.js'
import { AppError } from '../../lib/errors.js'

type ProviderRow = typeof acquisitionProviders.$inferSelect
type SettingsColumns = Pick<ProviderRow, 'settings' | 'settingsSecretEncrypted'>
export type StoredValues = Record<string, string | number | boolean>

const secretPurpose = 'acquisition-provider-secret'
const settingsPurpose = 'acquisition-provider-settings'

/** The shared secret as stored on a provider's row, and back. */
export const sealSecret = (secret: string) => encrypt(secretPurpose, secret)
export const openSecret = (sealed: string) => decrypt(secretPurpose, sealed)

/**
 * A provider did not accept the settings an admin saved: 422 with the provider's summary
 * as the message and its per-field messages in `details.fields`.
 */
export class ProviderSettingsRejected extends AppError {
  constructor(message: string, fields: Record<string, string> = {}) {
    super(422, 'provider_settings_rejected', message, { fields })
    this.name = 'ProviderSettingsRejected'
  }
}

function storedSecrets(row: SettingsColumns): Record<string, string> {
  return row.settingsSecretEncrypted ? JSON.parse(decrypt(settingsPurpose, row.settingsSecretEncrypted)) as Record<string, string> : {}
}

/** Every stored value, secrets included, as the provider is sent them. Null when none were saved. */
export function storedSettings(row: SettingsColumns): StoredValues | null {
  if (row.settings === null && row.settingsSecretEncrypted === null) return null
  return { ...row.settings, ...storedSecrets(row) }
}

/**
 * What a save leaves stored: the given values replace the plain ones (null and empty count
 * as unset), while a `secret` field left out keeps what `before` holds and null removes it.
 * Only keys and the type of secrets are checked here; the provider checks the rest.
 */
export function mergeSettings(fields: readonly ProviderSettingField[], given: ProviderSettingValues, before: SettingsColumns | null): { values: StoredValues; columns: SettingsColumns } {
  const errors: Record<string, string> = {}
  const byKey = new Map(fields.map((field) => [field.key, field]))
  for (const key of Object.keys(given)) if (!byKey.has(key)) errors[key] = 'This is not one of the settings'
  const kept = before ? storedSecrets(before) : {}
  const plain: StoredValues = {}
  const secrets: Record<string, string> = {}
  for (const field of fields) {
    const value = given[field.key]
    if (field.type !== 'secret') {
      if (value !== undefined && value !== null && value !== '') plain[field.key] = value
    } else if (value === undefined) {
      if (kept[field.key] !== undefined) secrets[field.key] = kept[field.key]!
    } else if (typeof value === 'string') {
      if (value !== '') secrets[field.key] = value
    } else if (value !== null) {
      errors[field.key] = 'This must be text'
    }
  }
  if (Object.keys(errors).length > 0) throw new ProviderSettingsRejected('Some settings are not valid', errors)
  return {
    values: { ...plain, ...secrets },
    columns: {
      settings: plain,
      settingsSecretEncrypted: Object.keys(secrets).length > 0 ? encrypt(settingsPurpose, JSON.stringify(secrets)) : null,
    },
  }
}

/**
 * A provider's settings as the admin API shows them: the fields it declares, the stored
 * plain values, and `true` for each `secret` field that has a value. Null for a provider
 * that declares none.
 */
export function shownSettings(row: SettingsColumns, capabilities: ProviderCapabilities | null): AcquisitionProviderSettings | null {
  if (!capabilities?.settings) return null
  const { fields, configured } = capabilities.settings
  const secrets = storedSecrets(row)
  const values: AcquisitionProviderSettings['values'] = {}
  for (const field of fields) {
    if (field.type === 'secret') {
      if (secrets[field.key] !== undefined) values[field.key] = true
    } else if (row.settings?.[field.key] !== undefined) {
      values[field.key] = row.settings[field.key]!
    }
  }
  return { fields, values, configured }
}
