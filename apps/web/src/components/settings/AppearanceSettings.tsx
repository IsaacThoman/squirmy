import { Check, Monitor, Moon, RotateCcw, Rows3, Rows4, Sun } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Row } from '@/components/ui/section'
import { Switch } from '@/components/ui/switch'
import {
  setAppearanceMode, setBackgroundColor, setColorTheme, setOverrideBackdrop, useAppearance, type AppearanceMode,
} from '@/lib/appearance'
import { normalizeHex } from '@/lib/color'
import {
  BACKGROUND_PRESETS, COLOR_THEMES, findColorTheme, isCustomBackgroundHex, isDarkBackground, resolveBackgroundHex,
  resolvePalette, type BackgroundChoice, type ColorTheme, type ThemeAppearance,
} from '@/lib/color-themes'
import { setDensity, useDensitySetting, type Density } from '@/lib/density'
import { localStorageLocation } from '@/lib/device'
import { cn } from '@/lib/utils'

const modes: { id: AppearanceMode; label: string; icon: typeof Sun }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
]

const densities: { id: Density; label: string; icon: typeof Sun }[] = [
  { id: 'comfortable', label: 'Comfortable', icon: Rows3 },
  { id: 'compact', label: 'Compact', icon: Rows4 },
]

/** The look of a selected and an unselected segment of a choice in this section. */
const segment = (selected: boolean) => cn(
  'flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 pointer-coarse:min-h-11 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring @xl:flex-none',
  // Filled in the action color: a quiet fill is hard to tell from the segments beside it.
  selected ? 'bg-primary font-medium text-primary-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-background' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
)

/** Light, dark or the system's choice, the display density, color theme and background. All are kept in this browser. */
export function AppearanceSettings() {
  const appearance = useAppearance()
  const modeLabel = useId()
  const themeLabel = useId()
  const densityLabel = useId()
  const backgroundLabel = useId()
  const customPickerId = useId()
  const overrideId = useId()
  const density = useDensitySetting()
  const currentTheme = findColorTheme(appearance.theme)
  const resolvedBg = resolveBackgroundHex(currentTheme, appearance.resolved, appearance.background)
  const isCustom = isCustomBackgroundHex(appearance.background)
  const [hexDraft, setHexDraft] = useState<string | null>(null)
  const displayedHex = hexDraft ?? resolvedBg

  const backgroundOptions: readonly { id: BackgroundChoice; name: string; color: string }[] = [
    { id: 'default', name: 'Default', color: resolveBackgroundHex(currentTheme, appearance.resolved, 'default') },
    ...BACKGROUND_PRESETS.map(preset => ({ id: preset.id as BackgroundChoice, name: preset.name, color: preset[appearance.resolved] })),
  ]

  const applyHex = (raw: string) => {
    setHexDraft(raw)
    const parsed = normalizeHex(raw)
    if (parsed && parsed.length === 7) setBackgroundColor(parsed as `#${string}`)
  }

  return (
    <>
      <Row label={<span id={modeLabel}>Theme</span>} description="System follows your device between light and dark.">
        <div role="group" aria-labelledby={modeLabel} className="flex w-full rounded-lg border p-0.5 @xl:w-auto">
          {modes.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={appearance.mode === id}
              onClick={() => setAppearanceMode(id)}
              className={segment(appearance.mode === id)}
            >
              <Icon aria-hidden className="size-4" />{label}
            </button>
          ))}
        </div>
      </Row>
      <Row label={<span id={densityLabel}>Density</span>} description="Compact fits more songs and albums on the screen. On a touch screen, rows keep their size.">
        <div role="group" aria-labelledby={densityLabel} className="flex w-full rounded-lg border p-0.5 @xl:w-auto">
          {densities.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={density === id} onClick={() => setDensity(id)} className={segment(density === id)}>
              <Icon aria-hidden className="size-4" />{label}
            </button>
          ))}
        </div>
      </Row>
      <div>
        <div id={themeLabel} className="text-sm font-medium">Color theme</div>
        <p className="mt-0.5 text-xs text-muted-foreground">Each theme has light and dark colors. Your choice is kept {localStorageLocation()}.</p>
        <div role="group" aria-labelledby={themeLabel} className="mt-3 grid grid-cols-2 gap-2 @md:grid-cols-3">
          {COLOR_THEMES.map(theme => {
            const selected = theme.id === appearance.theme
            return (
              <button
                key={theme.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setColorTheme(theme.id)}
                className={cn(
                  'min-w-0 rounded-lg border p-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring',
                  selected && 'ring-2 ring-foreground ring-offset-2 ring-offset-background',
                )}
              >
                <ThemePreview theme={theme} appearance={appearance.resolved} />
                <span className="mt-1.5 flex items-center gap-1 px-0.5 text-sm">
                  <span className="min-w-0 truncate">{theme.name}</span>
                  {selected && <Check aria-hidden className="size-3.5 shrink-0" />}
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between gap-2">
          <div>
            <div id={backgroundLabel} className="text-sm font-medium">Background color</div>
            <p className="mt-0.5 text-xs text-muted-foreground">Presets follow light and dark mode; a custom color stays as chosen.</p>
          </div>
          {appearance.background !== 'default' && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setHexDraft(null)
                setBackgroundColor('default')
              }}
              className="shrink-0"
            >
              <RotateCcw aria-hidden className="size-3.5" />Reset
            </Button>
          )}
        </div>
        <div role="group" aria-labelledby={backgroundLabel} className="mt-3 flex flex-wrap gap-2">
          {backgroundOptions.map(option => {
            const selected = appearance.background === option.id
            const darkSwatch = isDarkBackground(option.color)
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setHexDraft(null)
                  setBackgroundColor(option.id)
                }}
                className={cn(
                  'inline-flex items-center gap-2 rounded-full border px-2.5 py-1.5 pointer-coarse:min-h-11 text-sm outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring',
                  selected && 'border-foreground bg-accent/50 font-medium',
                )}
              >
                <span
                  aria-hidden
                  className="flex size-4 shrink-0 items-center justify-center rounded-full ring-1 ring-inset ring-foreground/25"
                  style={{ backgroundColor: option.color }}
                >
                  {selected && <Check className={cn('size-2.5 stroke-[3]', darkSwatch ? 'text-white' : 'text-black')} />}
                </span>
                <span>{option.name}</span>
              </button>
            )
          })}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label
            htmlFor={customPickerId}
            className={cn(
              'inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 pointer-coarse:min-h-11 text-sm transition-colors hover:bg-accent/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
              isCustom && 'border-foreground bg-accent/50 font-medium',
            )}
          >
            <span
              aria-hidden
              className="relative flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full ring-1 ring-inset ring-foreground/25"
              style={{ backgroundColor: resolvedBg }}
            >
              <input
                id={customPickerId}
                type="color"
                value={resolvedBg}
                aria-label="Custom background color"
                onChange={event => {
                  setHexDraft(null)
                  setBackgroundColor(event.target.value as `#${string}`)
                }}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              />
            </span>
            <span>Custom color</span>
          </label>
          <input
            type="text"
            aria-label="Custom background hex"
            value={displayedHex}
            onChange={event => applyHex(event.target.value)}
            onBlur={() => setHexDraft(null)}
            maxLength={7}
            spellCheck={false}
            placeholder="#0d1526"
            className="h-9 w-26 rounded-field border border-input bg-transparent px-2.5 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </div>
      <Row
        htmlFor={overrideId}
        label="Override background blurs"
        description="Use your app background color on album, artist, playlist, mix and Now Playing screens instead of blurred artwork."
      >
        <Switch id={overrideId} checked={appearance.overrideBackdrop} onCheckedChange={setOverrideBackdrop} />
      </Row>
    </>
  )
}

/** The app in miniature, in a theme's colors: the sidebar, a row of covers and the player. */
function ThemePreview({ theme, appearance }: { theme: ColorTheme; appearance: ThemeAppearance }) {
  const palette = resolvePalette(theme[appearance])
  return (
    <div aria-hidden className="flex h-16 overflow-hidden rounded-md border" style={{ backgroundColor: palette.background, borderColor: palette.border }}>
      <div className="flex w-1/4 flex-col gap-1 p-1.5" style={{ backgroundColor: palette.sidebar, borderRight: `1px solid ${palette.sidebarBorder}` }}>
        <div className="h-1.5 rounded-full" style={{ backgroundColor: palette.sidebarSelection }} />
        <div className="h-1 w-3/4 rounded-full" style={{ backgroundColor: palette.mutedText, opacity: 0.6 }} />
        <div className="h-1 w-2/3 rounded-full" style={{ backgroundColor: palette.mutedText, opacity: 0.6 }} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 items-center gap-1.5 px-2">
          {[0.9, 0.55, 0.3].map(strength => <div key={strength} className="aspect-square h-5 rounded-[3px]" style={{ backgroundColor: palette.action, opacity: strength }} />)}
          <div className="ml-1 flex min-w-0 flex-1 flex-col gap-1">
            <div className="h-1 w-4/5 rounded-full" style={{ backgroundColor: palette.text, opacity: 0.75 }} />
            <div className="h-1 w-1/2 rounded-full" style={{ backgroundColor: palette.mutedText }} />
          </div>
        </div>
        <div className="flex h-4 items-center gap-1.5 px-2" style={{ backgroundColor: palette.sidebar, borderTop: `1px solid ${palette.sidebarBorder}` }}>
          <div className="size-2 rounded-full" style={{ backgroundColor: palette.action }} />
          <div className="h-0.5 flex-1 rounded-full" style={{ backgroundColor: palette.mutedText, opacity: 0.5 }} />
        </div>
      </div>
    </div>
  )
}
