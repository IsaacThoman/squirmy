# iOS design system

The iPhone and iPad app is drawn in Apple's current design language: Liquid Glass, introduced in iOS 26 and tuned in iOS 27. The bar is Apple's own apps, Apple Music first: moving between it and Squirmy should not feel like a drop in craft. Squirmy keeps its own identity: monochrome surfaces, one purple accent, album art doing the colour, short literal copy.

Nothing here reaches Android, which has its own [Android design system](android-design.md), or the Apple TV app (`src/tv/`).

## Two layers

- **Glass is for the controls that float over content**: the tab bar and the mini-player in it, navigation bar buttons and toolbars, sheets, menus, popovers, alerts and the few floating controls. Content is never glass: rows, tiles, headers, artwork and lyrics sit on the page.
- **Never glass on glass.** A button inside a sheet or a toolbar group takes the container's glass, not its own.
- **The system draws the glass.** Use a system component (the native tab bar, native headers and sheets, system menus) or SwiftUI's glass (`glassEffect`, the `glass` and `glassProminent` button styles, `GlassEffectContainer` for neighbours that merge). Never imitate it with a blur and a tint: only system glass follows Reduce Transparency, Increase Contrast and the user's Liquid Glass setting in iOS 27.
- **Colour.** Surfaces and chrome are monochrome. The purple accent marks selection and the primary action only. Album pages and Now Playing take their colour from the cover; glass over them picks it up by itself, so it is never tinted by hand.

## Chrome

- **Tab bar.** The native tab bar (`NativeTabs` in `app/(tabs)/_layout.tsx`), with the mini-player as its bottom accessory. The accessory has a full and an inline form and draws no background of its own.
- **Top bars.** Buttons in the top corners are glass circles (icons) or capsules (text), 44 points, grouped when they belong together, in SF Symbols. Overflow goes behind one ⋯.
- **Sheets.** System sheets with detents. A sheet sets no background or corner radius: at a partial height it is inset glass, concentric with the screen; at full height it is opaque. Its title is the inline navigation title, with a glass ✕ to close and a glass ✓ to confirm where there is something to confirm.
- **Menus.** System menus and context menus, opened from the button or row they belong to, so they grow out of it. Group entries with dividers; the destructive one is last and red. Short lists of choices are menus, not pages of rows.
- **Alerts.** System alerts and confirmation dialogs, anchored to the button that asked when there is one.

## Shape, type and spacing

- **Concentric corners.** A shape inside another keeps the same centre for its corner: its radius is the outer radius minus the inset between them.
- **Type.** San Francisco through the system text styles, so every label follows Dynamic Type up to the accessibility sizes. Titles are bold; supporting lines are the secondary label colour, not a smaller weight.
- **Lists.** Section headers in title case, never all capitals. Separators start under the title, not at the screen edge.

## Motion and haptics

- Presentations grow from their source: pages from a tile with the zoom transition, menus and sheets from their button, Now Playing from the mini-player.
- Every animation can be interrupted and follows the finger. Reduce Motion swaps movement for a cross-fade.
- Haptics only where Apple's apps use them: selection changes, a toggle, a snap into place, a completed drag.

## Accessibility

- Every control has a VoiceOver label and the right trait, and custom rows expose their actions as accessibility actions.
- Hit targets are at least 44 by 44 points.
- Text and controls keep their contrast on every backdrop, light and dark, with Increase Contrast on.
