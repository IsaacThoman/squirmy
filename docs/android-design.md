# Android design system

The Android app is drawn in Material 3 Expressive. The design system is `apps/mobile/src/material/`; every component and token is on show in the gallery at `/dev/material` (Settings → Material gallery in a development build). The iOS app stays the reference for what each screen shows and does: Material decides how it looks and moves on Android.

Nothing here reaches iOS or tvOS. Android code goes in the non-`.ios` file of a platform pair or behind `Platform.OS === 'android'`, and `.ios` files never import `src/material`.

## Theme

- **Colour.** Android 12 and later take the wallpaper's scheme (Material You); older versions use the Squirmy purple seed `#5B439E` (Tonal Spot, 2025 spec). Light and dark follow the system. `<ContentScheme artwork={…}>` recolours a page from its cover (Content variant, seeded from the cover's ThumbHash). Read roles with `useM3Colors()`. The shared `useColors()` palette maps onto the same roles on Android, so screens not yet redrawn sit in the scheme too.
- **Type.** Google Sans Flex, bundled (SIL Open Font License 1.1). `<Text variant="titleMedium">` or `typeStyle(role)`; every role has an `…Emphasized` twin. Text grows with the system font size.
- **Icons.** Material Symbols Rounded (Apache 2.0), outlined, filled when selected. App code keeps SF Symbol names: the map in `src/ui.tsx` translates them, and `androidIcons.test.ts` checks every used name has a glyph.
- **Shape, motion, elevation.** `shape`, `motion` (Reanimated springs: `spatial` for position and shape, `effects` for colour and opacity), `elevation` and `state` (state-layer opacities) in `src/material/tokens.ts`.
- **Haptics.** `haptics.toggleOn`, `segmentTick` and the rest, from Android's own haptic constants.

## Components

Import from `src/material`:

| Need | Component |
| --- | --- |
| Actions | `Button` (filled, tonal, outlined, text, elevated; XS–XL; toggle), `IconButton`, `ButtonGroup`, `ConnectedButtonGroup`, `SegmentedButtons`, `Fab` |
| Rows and blocks | `ListItem` (1–3 lines, leading icon, cover or avatar), `ListGroup`, `SectionHeader`, `Card`, `Chip` |
| Input | `TextField` (outlined, with a floating label, supporting text, error and a counter) |
| Page chrome | `TopAppBar` with `AppBarTitle` and `useAppBarScroll` (small, medium and large flexible bars that collapse on the UI thread; `collapseAt` hands a page's own title over to a small bar as it scrolls away), `SearchBar`, `NavigationBar` |
| Overlays | `MenuSheet`, `DropdownMenu` with `MenuAnchor`, `Dialog`, `BottomSheet` |
| Controls and progress | `Switch`, `Slider`, `LoadingIndicator`, `LinearProgress`, `CircularProgress` (wavy or flat) |

There are no snackbars or toasts (`noToasts.test.mjs`).

## Collection pages

Albums, artists, playlists, Liked Songs and the other song pages share one Android chrome (`src/library/PageChrome.tsx`; iOS keeps `PageChrome.ios.tsx`):

- A small top app bar over the page, transparent at the top and filled with the page's own title once the header's title scrolls under it. The page is recoloured from its cover with `ContentScheme`, once.
- A header with the cover, an emphasized title, the credit in `primary`, the details, and the actions as a row of tonal icon buttons (`HeaderParts.tsx`). There is no Play or Shuffle button: a collection plays and shuffles from its ⋯ menu, which is a bottom sheet with a header and grouped list items.
- One song row everywhere (`songListRows.tsx`): React Native only, 64 dp (56 dp numbered without a credit), a filled heart when liked, `PlayingBars` on the playing row, a ripple, long-press for the menu, and Android swipes: towards the end plays next, towards the start adds to the queue, or removes the song from a playlist you can edit.
- A playlist being reordered draws every row with a remove button and a drag handle (`ReorderRows.tsx`); a held row follows the finger on the UI thread and scrolls the list near its edges.
- Track options, credits, track info, add to playlist and name playlist are Compose bottom sheets (`TrackSheets.tsx`), routed as transparent modals so they open above Now Playing too.

The tab shell (`src/material/shell/MaterialTabs.tsx`) is expo-router's tabs with the navigation bar and a docked mini-player card above it; Now Playing grows out of the card. Tab switches fade through. Predictive back is on (`android.predictiveBackGestureEnabled`).

## React Native or Compose

`@expo/ui`'s Jetpack Compose components are real Material 3 Expressive, but each `Host` is a native view with its own composition. The switch, slider, loading indicator, progress indicators, dialog and bottom sheets are Compose; everything that can appear in a scrolling list is React Native, with Android's native ripple as its state layer. Never put a Compose `Host` in the rows of a long list (a settings group with a few switches is fine): measured in a release build, pushing a page of 100 rows with a Compose switch in each made its worst UI-thread frame about 158 ms against about 20 ms with a React Native control, and flinging a long list of them dropped more frames.

## Performance

Animations run on the UI thread (Reanimated shared values or the native driver), never from React state per frame. Rows are memoized `ListItem`s without shared values. Measure jank in a release build with `adb shell dumpsys gfxinfo <package> framestats`, not under Metro.
