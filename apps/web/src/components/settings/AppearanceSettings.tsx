import { artworkBackgrounds, backgroundFill, backgroundSwatches } from '@squirmy/client-core'
import { Check, Pipette, Monitor, Moon, Rows3, Rows4, Sun } from 'lucide-react'
import { useId } from 'react'
import { Row } from '@/components/ui/section'
import { Switch } from '@/components/ui/switch'
import { setAppearanceMode, setArtworkBackground, setBackgroundColor, setColorTheme, setVibrant, useAppearance, type AppearanceMode } from '@/lib/appearance'
import { COLOR_THEMES, findColorTheme, withBackground, resolvePalette, type ColorTheme, type ThemeAppearance } from '@/lib/color-themes'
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

/** Light, dark or the system's choice, the display density and the color theme. All are kept in this browser. */
export function AppearanceSettings() {
  const appearance = useAppearance()
  const mode = appearance.resolved
  const background = appearance.backgrounds?.[mode]
  const artwork = appearance.artwork ?? 'blurred'
  const vibrantId = useId()
  const modeLabel = useId()
  const themeLabel = useId()
  const densityLabel = useId()
  const density = useDensitySetting()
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
      <Row label="Background color" description={<>For {mode} mode. Brightness adjusts for readability.</>}>
        <div role="group" aria-label="Background color" className="flex flex-wrap items-center gap-1 pointer-coarse:gap-0">
          {backgroundSwatches.map(swatch => (
            <button key={swatch.name} type="button" aria-label={swatch.name} title={swatch.name}
              aria-pressed={background === swatch[mode]} onClick={() => setBackgroundColor(mode, swatch[mode])}
              className="grid size-8 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11">
              <span className="grid size-7 place-items-center rounded-full border border-foreground/30" style={{ backgroundColor: backgroundFill(swatch[mode], mode) }}>
                {background === swatch[mode] && <Check className="size-4" aria-hidden />}
              </span>
            </button>
          ))}
          <label className="relative grid size-8 place-items-center rounded-full border border-input focus-within:ring-2 focus-within:ring-ring pointer-coarse:size-11"
            style={{ backgroundColor: background && backgroundFill(background, mode) }}>
            <Pipette aria-hidden className="size-4" />
            <input type="color" aria-label="Custom background color" className="absolute inset-0 size-full cursor-pointer opacity-0"
              value={background ?? findColorTheme(appearance.theme)[mode].background} onChange={event => setBackgroundColor(mode, event.target.value)} />
          </label>
          <button type="button" className="ml-1 text-xs font-medium text-primary hover:underline disabled:text-muted-foreground pointer-coarse:size-11" disabled={!background}
            onClick={() => setBackgroundColor(mode)}>Reset</button>
        </div>
      </Row>
      <Row label="Artwork backgrounds" description={artwork === 'off' ? 'Use the app background on collection pages and in Now Playing.'
        : artwork === 'solid' ? 'Use one color from the cover.' : 'Show blurred cover art behind the music.'}>
        <div role="group" aria-label="Artwork backgrounds" className="flex w-full rounded-lg border p-0.5 @xl:w-auto">
          {artworkBackgrounds.map(({ value, label }) => (
            <button key={value} type="button" aria-pressed={artwork === value} onClick={() => setArtworkBackground(value)} className={segment(artwork === value)}>{label}</button>
          ))}
        </div>
      </Row>
      {artwork === 'blurred' && <Row label="Vibrant" htmlFor={vibrantId} description="Brighten blurred artwork in dark mode.">
        <Switch id={vibrantId} checked={!!appearance.vibrant} onCheckedChange={setVibrant} />
      </Row>}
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
                <ThemePreview theme={theme} appearance={mode} background={background} />
                <span className="mt-1.5 flex items-center gap-1 px-0.5 text-sm">
                  <span className="min-w-0 truncate">{theme.name}</span>
                  {selected && <Check aria-hidden className="size-3.5 shrink-0" />}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

/** The app in miniature, in a theme's colors: the sidebar, a row of covers and the player. */
function ThemePreview({ theme, appearance, background }: { theme: ColorTheme; appearance: ThemeAppearance; background?: string }) {
  const palette = resolvePalette(withBackground(theme[appearance], appearance, background))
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
