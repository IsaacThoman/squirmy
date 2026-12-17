import { contrastRatio, flattenHex, lightness, mixHex, mostReadable, solidHex } from './color'

/**
 * Color themes. A theme gives each appearance (light and dark) a few colors; every color it
 * leaves out is derived from its background, text and action colors, so a theme can be three
 * colors per appearance.
 *
 * The default theme's colors are also written out in `index.css`, which is what shows before
 * this code runs. `color-themes.test.ts` fails when the two drift apart.
 */
export const THEME_ROLES = [
  'background', 'surface', 'raisedSurface', 'hover', 'text', 'mutedText', 'border', 'input',
  'action', 'actionText', 'focus', 'sidebar', 'sidebarSelection', 'sidebarBorder', 'error',
] as const
export type ThemeRole = (typeof THEME_ROLES)[number]

export const THEME_APPEARANCES = ['light', 'dark'] as const
export type ThemeAppearance = (typeof THEME_APPEARANCES)[number]

/** The colors every theme sets itself. */
type BaseColors = Record<'background' | 'text' | 'action', string>
export type ThemeColors = BaseColors & Partial<Record<ThemeRole, string>>
export type ThemePalette = Record<ThemeRole, string>

export type ColorTheme = {
  id: string
  name: string
  light: ThemeColors
  dark: ThemeColors
}

export const DEFAULT_COLOR_THEME_ID = 'squirmy'

// Keep the frame neutral. Only actions, their labels and focus change with the accent.
const light = {
  background: '#ffffff', surface: '#ffffff', raisedSurface: '#f3f3f5', hover: '#e9e9ed',
  text: '#18181b', mutedText: '#64646d', border: '#e4e4e7', sidebar: '#f4f4f6',
  sidebarSelection: '#e2e2e7', sidebarBorder: '#dedee3', error: '#bf2432',
}
const dark = {
  background: '#171719', surface: '#202023', raisedSurface: '#29292d', hover: '#353539',
  text: '#fafafa', mutedText: '#adadb6', border: '#333337', sidebar: '#0d0d0f',
  sidebarSelection: '#29292d', sidebarBorder: '#28282b', error: '#ff737b',
}

function theme(id: string, name: string, day: string, night: string): ColorTheme {
  return { id, name, light: { ...light, action: day }, dark: { ...dark, action: night } }
}

export const COLOR_THEMES: readonly ColorTheme[] = [
  theme(DEFAULT_COLOR_THEME_ID, 'Squirmy', '#5b439e', '#8b74f2'),
  theme('pulpo', 'Pulpo', '#18181b', '#fafafa'),
  theme('ocean', 'Ocean', '#0b6fbd', '#4fb0ee'),
  theme('forest', 'Forest', '#187043', '#5cc48a'),
  theme('ember', 'Ember', '#b34514', '#f08a4b'),
]

/** The theme with this id, or the default when the id is unknown (a theme that was removed). */
export function findColorTheme(id: string | null | undefined): ColorTheme {
  return COLOR_THEMES.find(theme => theme.id === id) ?? COLOR_THEMES[0]
}

/** Painted as a solid fill, so a translucent color is flattened onto the background. */
const OPAQUE: ReadonlySet<ThemeRole> = new Set(['background', 'surface', 'raisedSurface', 'text', 'action', 'actionText', 'sidebar'])

/**
 * WCAG's minimum for what identifies a control that has no words of its own (a text field's edge,
 * a slider's track): 3:1 against what is around it.
 */
export const NON_TEXT_CONTRAST = 3

/** The surfaces a control can sit on: the page, cards and dialogs, quiet fills, the sidebar and the player. */
export const CONTROL_SURFACES = ['background', 'surface', 'raisedSurface', 'sidebar'] as const satisfies readonly ThemeRole[]

/**
 * `from` with as little of `to` mixed in as stands `ratio`:1 apart from each of `against`. The
 * search runs on the rounded colors, so the answer passes as written.
 */
function leastMix(from: string, to: string, against: readonly string[], ratio: number): string {
  const passes = (amount: number) => against.every(color => contrastRatio(mixHex(from, to, amount), color) >= ratio)
  let low = 0
  let high = 1
  for (let step = 0; step < 24; step++) {
    const middle = (low + high) / 2
    if (passes(middle)) high = middle
    else low = middle
  }
  return mixHex(from, to, high)
}

/**
 * How a color the theme leaves out follows its background, text and action colors (and its
 * sidebar, for what sits on it). Muted text is as light as it can be while it still reads at
 * 4.5:1 on every surface it is drawn on: quiet fills, hovered and selected rows, the sidebar.
 * `resolved` holds the roles before this one in `THEME_ROLES`.
 */
function derivedColor(role: ThemeRole, { background, text, action, sidebar }: BaseColors & { sidebar: string }, dark: boolean, resolved: Partial<ThemePalette>): string {
  switch (role) {
    // Cards and menus lift off a dark page enough to show over the sidebar; a light page stays flat.
    case 'surface': return dark ? mixHex(background, text, 0.05) : background
    case 'raisedSurface': return mixHex(background, text, dark ? 0.09 : 0.045)
    case 'hover': return mixHex(background, text, dark ? 0.11 : 0.06)
    case 'mutedText': return mixHex(text, background, 0.35)
    case 'border': return mixHex(background, text, 0.1)
    // The edge of an empty text field, a select and a slider's track: nothing else shows where they
    // are, so it stands 3:1 off every surface they sit on, and no further, to stay quiet.
    case 'input': return leastMix(background, text, CONTROL_SURFACES.map(surface => resolved[surface] ?? background), NON_TEXT_CONTRAST + 0.05)
    case 'actionText': return mostReadable(action, ['#ffffff', background, text, '#000000'])
    case 'focus': return action
    // Dark sidebars sit a touch below the page (a negative mix extrapolates past the background).
    case 'sidebar': return mixHex(background, text, dark ? -0.015 : 0.02)
    // From the sidebar, not the page: a sidebar darker than the page would otherwise swallow it.
    case 'sidebarSelection': return mixHex(sidebar, text, dark ? 0.09 : 0.065)
    case 'sidebarBorder': return mixHex(background, text, dark ? 0.08 : 0.09)
    // Readable on its own 10 % tint, as form errors and danger badges draw it.
    case 'error': return dark ? '#fa5e5a' : '#c81f2a'
    case 'background': return background
    case 'text': return text
    case 'action': return action
  }
}

/** Every role's color for one appearance: the theme's own colors, else derived from its base colors. */
export function resolvePalette(colors: ThemeColors): ThemePalette {
  const background = solidHex(colors.background)
  const base = { background, text: flattenHex(colors.text, background), action: flattenHex(colors.action, background) }
  // Follows the colors themselves, so a dark palette derives sensibly whichever appearance holds it.
  const dark = lightness(base.background) < lightness(base.text)
  const sidebar = flattenHex(colors.sidebar ?? derivedColor('sidebar', { ...base, sidebar: background }, dark, {}), background)
  const palette: Partial<ThemePalette> = { sidebar }
  for (const role of THEME_ROLES) {
    const color = role in base ? base[role as keyof BaseColors] : colors[role] ?? derivedColor(role, { ...base, sidebar }, dark, palette)
    palette[role] = OPAQUE.has(role) ? flattenHex(color, background) : color
  }
  return palette as ThemePalette
}

/** The palette as the CSS custom properties `index.css` declares. */
export function paletteVariables(palette: ThemePalette): Record<string, string> {
  return {
    '--background': palette.background,
    '--foreground': palette.text,
    '--card': palette.surface,
    '--card-foreground': palette.text,
    '--popover': palette.surface,
    '--popover-foreground': palette.text,
    '--primary': palette.action,
    '--primary-foreground': palette.actionText,
    '--secondary': palette.raisedSurface,
    '--secondary-foreground': palette.text,
    '--muted': palette.raisedSurface,
    '--muted-foreground': palette.mutedText,
    '--accent': palette.hover,
    '--accent-foreground': palette.text,
    '--destructive': palette.error,
    '--destructive-foreground': mostReadable(solidHex(palette.error), ['#ffffff', '#000000']),
    '--border': palette.border,
    '--input': palette.input,
    '--ring': palette.focus,
    '--sidebar': palette.sidebar,
    '--sidebar-foreground': palette.text,
    '--sidebar-accent': palette.sidebarSelection,
    '--sidebar-accent-foreground': palette.text,
    '--sidebar-border': palette.sidebarBorder,
  }
}

function declarations(colors: ThemeColors): string {
  return Object.entries(paletteVariables(resolvePalette(colors))).map(([name, value]) => `${name}:${value};`).join('')
}

/**
 * The stylesheet that applies a theme: its colors for each appearance. The default theme yields
 * nothing, so `index.css` applies untouched.
 */
export function colorThemeStylesheet(theme: ColorTheme): string {
  if (theme.id === DEFAULT_COLOR_THEME_ID) return ''
  // :root plus a class outranks the `:root` and `.dark` blocks of index.css whatever the load order.
  return `:root:not(.dark){${declarations(theme.light)}}:root.dark{${declarations(theme.dark)}}`
}
