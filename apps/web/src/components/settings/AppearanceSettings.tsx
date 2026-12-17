import { Check, Monitor, Moon, Rows3, Rows4, Sun } from 'lucide-react'
import { useId, useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { setSingleKeyShortcuts, singleKeyShortcutsEnabled } from '@/player/shortcuts'
import { Row } from '@/components/ui/section'
import { setAppearanceMode, setColorTheme, useAppearance, type AppearanceMode } from '@/lib/appearance'
import { COLOR_THEMES } from '@/lib/color-themes'
import { setDensity, useDensitySetting, type Density } from '@/lib/density'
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
  const modeLabel = useId()
  const themeLabel = useId()
  const densityLabel = useId()
  const density = useDensitySetting()
  const [shortcuts, setShortcuts] = useState(singleKeyShortcutsEnabled)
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
        <p className="mt-0.5 text-xs text-muted-foreground">Choose the accent for buttons, hearts and focus.</p>
        <div role="group" aria-labelledby={themeLabel} className="mt-3 flex flex-wrap gap-2">
          {COLOR_THEMES.map(theme => {
            const selected = theme.id === appearance.theme
            return (
              <button
                key={theme.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setColorTheme(theme.id)}
                className={cn(
                  'flex min-h-11 items-center gap-2 rounded-full px-3 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring',
                  selected && 'bg-accent font-medium',
                )}
              >
                <span aria-hidden className="size-5 rounded-full" style={{ backgroundColor: theme[appearance.resolved].action }} />
                <span className="flex items-center gap-1 text-sm">
                  <span className="min-w-0 truncate">{theme.name}</span>
                  {selected && <Check aria-hidden className="size-3.5 shrink-0" />}
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <Row htmlFor="single-key-shortcuts" label="Single-key shortcuts" description="Use keys like Q for the queue and M to mute. Shortcuts with Ctrl or ⌘ always work.">
        <Switch id="single-key-shortcuts" checked={shortcuts} onCheckedChange={enabled => {
          setSingleKeyShortcuts(enabled)
          setShortcuts(singleKeyShortcutsEnabled())
        }} />
      </Row>
    </>
  )
}
