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
| Actions | `Button` (filled, tonal, outlined, text, elevated; XS–XL; toggle; `busy`, `destructive`), `IconButton`, `ButtonGroup`, `ConnectedButtonGroup`, `SegmentedButtons`, `Fab` |
| Rows and blocks | `ListItem` (1–3 lines, or wrapping freely with `supportingLines={0}`; leading icon, cover or avatar), `ListGroup`, `SectionHeader`, `Card`, `Chip`, `MaterialShape` (a cookie, clover or burst behind a hero's mark) |
| Page chrome | `TopAppBar` with `AppBarTitle` and `useAppBarScroll` (small, medium and large flexible bars that collapse on the UI thread), `SearchBar`, `NavigationBar` |
| Overlays | `MenuSheet`, `DropdownMenu` with `MenuAnchor`, `Dialog` (destructive buttons in `error`), `ChoiceDialog` (a radio list), `BottomSheet` |
| Forms | `TextField` (outlined or filled, floating label, supporting and error text, a trailing button such as a password's show/hide), `useKeyboardInset` |
| Controls and progress | `Switch`, `Slider`, `LoadingIndicator`, `LinearProgress`, `CircularProgress` (wavy or flat) |

There are no snackbars or toasts (`noToasts.test.mjs`).

**Confirmations.** Shared code asks with `showAlert(title, message, buttons, options)` from `src/dialog`, which takes `Alert.alert`'s arguments. iOS shows the system alert; Android shows the Material dialog from `DialogHost` in the root layout: the Cancel-style button dismisses, the last other button is the confirm button at the end, a `destructive` one is drawn in `error`, Title Case labels become sentence case (`sentenceCase` in `src/dialogButtons.ts`), and back answers Cancel. Never call `Alert.alert` in Android code.

**Settings pages.** `src/account/SettingsList.tsx` is the vocabulary of Settings, Downloads, Your uploads and Storage: `SettingsPage` (a large top app bar), `SettingsSection` (a heading, one segmented group and small print), `SwitchItem`, `ChoiceItem` (the value as supporting text, a `ChoiceDialog` to change it), `ValueItem` and `ActionItem`.

**Forms and the keyboard.** Edge to edge, the window no longer resizes for the keyboard and `KeyboardAvoidingView` measures the wrong frame. Pad a form's page by `useKeyboardInset(scrollRef)`, which also scrolls the focused field and the room under it above the keyboard. Sheets (`presentation: 'formSheet'`) move above the keyboard themselves.

The tab shell (`src/material/shell/MaterialTabs.tsx`) is expo-router's tabs with the navigation bar and a docked mini-player card above it; Now Playing grows out of the card. Tab switches fade through. Predictive back is on (`android.predictiveBackGestureEnabled`).

## React Native or Compose

`@expo/ui`'s Jetpack Compose components are real Material 3 Expressive, but each `Host` is a native view with its own composition. The switch, slider, loading indicator, progress indicators, dialog and bottom sheets are Compose; everything that can appear in a scrolling list is React Native, with Android's native ripple as its state layer. Never put a Compose `Host` in the rows of a long list (a settings group with a few switches is fine): measured in a release build, pushing a page of 100 rows with a Compose switch in each made its worst UI-thread frame about 158 ms against about 20 ms with a React Native control, and flinging a long list of them dropped more frames.

## Performance

Animations run on the UI thread (Reanimated shared values or the native driver), never from React state per frame. Rows are memoized `ListItem`s without shared values. Measure jank in a release build with `adb shell dumpsys gfxinfo <package> framestats`, not under Metro.
