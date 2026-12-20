import { VISUALIZER_MODES, type VisualizerModeId } from '@squirmy/visualizers'
import { Check, Monitor, Moon, Rows3, Rows4, Sun } from 'lucide-react'
import { useId } from 'react'
import { Separator } from '@/components/ui/feedback'
import { Row } from '@/components/ui/section'
import { Select, type SelectOption } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { setAppearanceMode, setColorTheme, useAppearance, type AppearanceMode } from '@/lib/appearance'
import { COLOR_THEMES, resolvePalette, type ColorTheme, type ThemeAppearance } from '@/lib/color-themes'
import { setDensity, useDensitySetting, type Density } from '@/lib/density'
import { cn } from '@/lib/utils'
import { setVisualizerSettings, useVisualizerSettings, type VisualizerQuality } from '@/player/visualizer-settings'

const visualizerModeOptions: SelectOption<VisualizerModeId>[] = VISUALIZER_MODES.map(mode => ({
  value: mode.id,
  label: mode.name,
}))

const visualizerQualityOptions: SelectOption<VisualizerQuality>[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low (battery saver)' },
]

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
  const modeLabel = useId()
  const themeLabel = useId()
  const densityLabel = useId()
  const density = useDensitySetting()
  const visualizer = useVisualizerSettings()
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
        <p className="mt-0.5 text-xs text-muted-foreground">Each theme has light and dark colors. Your choice is kept in this browser.</p>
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
      <Separator />
      <div className="flex flex-col gap-4">
        <div>
          <h3 className="text-sm font-medium">Visualizer</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Real-time GPU visuals driven by live audio and song rhythm. Kept in this browser.</p>
        </div>
        <Row htmlFor="visualizer-default-mode" label="Default mode" description="The shader opened when you launch the full-screen visualizer (V).">
          <Select
            id="visualizer-default-mode"
            label="Default mode"
            value={visualizer.mode}
            options={visualizerModeOptions}
            onValueChange={mode => setVisualizerSettings({ mode })}
            className="w-48"
          />
        </Row>
        <Row
          htmlFor="visualizer-ambient-backdrop"
          label="Reactive Liquid Aura backdrop"
          description="Upgrades Now Playing’s turning cover colors to an audio-reactive WebGL2 fluid shader."
        >
          <Switch
            id="visualizer-ambient-backdrop"
            checked={visualizer.ambientBackdrop}
            onCheckedChange={ambientBackdrop => setVisualizerSettings({ ambientBackdrop })}
          />
        </Row>
        <Row
          htmlFor="visualizer-popout-scope"
          label="Mini oscilloscope in pop-out player"
          description="Shows a live waveform and spectrum strip inside the pop-out player window."
        >
          <Switch
            id="visualizer-popout-scope"
            checked={visualizer.popOutScope}
            onCheckedChange={popOutScope => setVisualizerSettings({ popOutScope })}
          />
        </Row>
        <Row htmlFor="visualizer-quality" label="Render quality" description="Low caps pixel density and frame rate to save battery.">
          <Select
            id="visualizer-quality"
            label="Render quality"
            value={visualizer.quality}
            options={visualizerQualityOptions}
            onValueChange={quality => setVisualizerSettings({ quality })}
            className="w-48"
          />
        </Row>
      </div>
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
