import type { AcquisitionProviderSettings, ProviderSettingField, ProviderSettingValues } from '@squirmy/contracts'

/**
 * What the form holds for each field, by key. Text, folders, numbers and choices are the text
 * on screen; a switch is its state. A secret is only what was typed: empty leaves the stored
 * one alone.
 */
export type SettingsDraft = Record<string, string | boolean>

export type StoredValues = AcquisitionProviderSettings['values']

/** A select cannot hold "no value"; this stands for it in one that may be left unset. */
export const UNSET = '__unset'

/** Where a form starts: the stored values, else each field's default. */
export function settingsDraft(fields: readonly ProviderSettingField[], stored: StoredValues = {}): SettingsDraft {
  const draft: SettingsDraft = {}
  for (const field of fields) {
    const value = stored[field.key] ?? field.default
    if (field.type === 'secret') draft[field.key] = ''
    else if (field.type === 'boolean') draft[field.key] = value === true
    else if (field.type === 'select') draft[field.key] = typeof value === 'string' ? value : field.required ? field.options?.[0]?.value ?? '' : UNSET
    else draft[field.key] = value === undefined || typeof value === 'boolean' ? '' : String(value)
  }
  return draft
}

type Checked = { values: ProviderSettingValues; errors: Record<string, string> }

/**
 * The values to save, and what is wrong with the draft by field key. Every plain field with a
 * value is sent, since saving replaces them all; a secret is sent only when one was typed.
 */
export function settingsValues(fields: readonly ProviderSettingField[], draft: SettingsDraft, stored: StoredValues = {}): Checked {
  const values: ProviderSettingValues = {}
  const errors: Record<string, string> = {}
  for (const field of fields) {
    const entry = draft[field.key]
    if (field.type === 'boolean') {
      values[field.key] = entry === true
      continue
    }
    const text = typeof entry === 'string' && entry !== UNSET ? (field.type === 'secret' ? entry : entry.trim()) : ''
    if (!text) {
      if (field.required && !(field.type === 'secret' && stored[field.key] === true)) errors[field.key] = 'Required'
      continue
    }
    if (field.type !== 'number') {
      values[field.key] = text
      continue
    }
    const number = Number(text)
    if (!Number.isFinite(number)) errors[field.key] = 'Enter a number'
    else if (field.min !== undefined && number < field.min) errors[field.key] = `At least ${field.min}`
    else if (field.max !== undefined && number > field.max) errors[field.key] = `At most ${field.max}`
    else values[field.key] = number
  }
  return { values, errors }
}
