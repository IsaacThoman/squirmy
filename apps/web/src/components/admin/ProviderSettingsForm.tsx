import type { ProviderSettingField } from '@squirmy/contracts'
import { Fragment, useEffect } from 'react'
import { errorMessage } from '@/api/errors'
import { useFolderListing, useNativeFolderPicker } from '@/api/folders'
import { FolderPicker } from '@/components/auth/FolderPicker'
import { Field, Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { SwitchRow } from './ManagedSwitch'
import { OptionGroup } from './Panel'
import { UNSET, type SettingsDraft, type StoredValues } from './provider-settings'

const NONE = {}

type FieldsProps = {
  fields: readonly ProviderSettingField[]
  /** The saved values when editing, which say whether a secret is stored. */
  stored?: StoredValues
  draft: SettingsDraft
  onChange: (draft: SettingsDraft) => void
  /** Messages by field key: the form's own checks, or the provider's when it refused a save. */
  errors?: Record<string, string>
  /** Starts the ids of the controls, so two forms on a page do not share any. */
  idPrefix: string
}

/** The fields a provider declares, drawn in its order. Used to add a provider and to edit one. */
export function ProviderSettingsFields({ fields, stored = NONE, draft, onChange, errors = NONE, idPrefix }: FieldsProps) {
  // Switches next to each other share one card, as options do in the other dialogs.
  const groups: ProviderSettingField[][] = []
  for (const field of fields) {
    const last = groups.at(-1)
    if (field.type === 'boolean' && last?.[0]?.type === 'boolean') last.push(field)
    else groups.push([field])
  }
  const set = (key: string, value: string | boolean) => onChange({ ...draft, [key]: value })
  return (
    <>
      {groups.map(group => {
        const field = group[0]!
        const id = `${idPrefix}-${field.key}`
        const text = typeof draft[field.key] === 'string' ? draft[field.key] as string : ''
        const error = errors[field.key]
        const described = error || field.help ? `${id}-message` : undefined
        if (field.type === 'boolean') {
          return (
            <Fragment key={field.key}>
              <OptionGroup>
                {group.map(item => <SwitchRow key={item.key} label={item.label} description={item.help ?? ''} checked={draft[item.key] === true} onChange={checked => set(item.key, checked)} />)}
              </OptionGroup>
              {group.map(item => errors[item.key] && <p key={item.key} className="text-xs text-destructive">{item.label}: {errors[item.key]}</p>)}
            </Fragment>
          )
        }
        if (field.type === 'folder') return <FolderField key={field.key} field={field} value={text} error={error} onChange={value => set(field.key, value)} />
        if (field.type === 'select') {
          const options = field.options ?? []
          return (
            <Field key={field.key} label={field.label} htmlFor={id} error={error} hint={field.help}>
              <Select
                id={id} label={field.label} className="w-full" aria-describedby={described}
                value={text || UNSET}
                options={field.required ? options : [{ value: UNSET, label: 'Not set' }, ...options]}
                onValueChange={value => set(field.key, value)}
              />
            </Field>
          )
        }
        if (field.type === 'number') {
          return (
            <Field key={field.key} label={field.label} htmlFor={id} error={error} hint={field.help}>
              <div className="flex items-center gap-2">
                <Input
                  id={id} type="number" inputMode="decimal" step="any" min={field.min} max={field.max} placeholder={field.placeholder}
                  value={text} onChange={event => set(field.key, event.target.value)}
                  aria-invalid={!!error} aria-describedby={described} className="w-28 tabular"
                />
                {field.unit && <span className="text-sm text-muted-foreground">{field.unit}</span>}
              </div>
            </Field>
          )
        }
        const saved = field.type === 'secret' && stored[field.key] === true
        return (
          <Field key={field.key} label={field.label} htmlFor={id} error={error} hint={saved ? 'Saved and never shown. Type a new one to replace it.' : field.help}>
            <Input
              id={id} value={text} onChange={event => set(field.key, event.target.value)}
              aria-invalid={!!error} aria-describedby={described}
              {...(field.type === 'secret'
                ? { type: 'password', autoComplete: 'off', spellCheck: false, className: 'font-mono', placeholder: saved ? '••••••••' : field.placeholder }
                : { placeholder: field.placeholder })}
            />
          </Field>
        )
      })}
    </>
  )
}

/**
 * A folder on the server, chosen as library folders are: the folder on screen is the value.
 * A path that cannot be listed stays as typed, so the provider is the one to refuse it.
 */
function FolderField({ field, value, error, onChange }: { field: ProviderSettingField; value: string; error?: string; onChange: (path: string) => void }) {
  const listing = useFolderListing(value || undefined)
  const native = useNativeFolderPicker(onChange)
  // Without a value the server lists its home folder, which is then the folder on screen.
  const listed = listing.data?.path
  useEffect(() => {
    if (listed && !value) onChange(listed)
    // Only a listing that arrived names the folder; `onChange` is the form's setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listed])
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium leading-none">{field.label}</span>
      <FolderPicker
        path={value || listed}
        listing={listing.data}
        error={error ?? (listing.isError ? errorMessage(listing.error) : undefined)}
        onBrowse={onChange}
        onPickNative={native.onPickNative}
        pickingNative={native.pickingNative}
        checkingNative={native.checkingNative}
      />
      {field.help && <p className="text-xs text-muted-foreground">{field.help}</p>}
    </div>
  )
}
