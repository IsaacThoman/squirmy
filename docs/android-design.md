# Android design system

The Android app is drawn in Material 3 Expressive. The design system is `apps/mobile/src/material/`; every component and token is on show in the gallery at `/dev/material` (Settings → Material gallery in a development build). The iOS app stays the reference for what each screen shows and does: Material decides how it looks and moves on Android.

Nothing here reaches iOS or tvOS. Android code goes in the non-`.ios` file of a platform pair or behind `Platform.OS === 'android'`, and `.ios` files never import `src/material`.

## Theme

- **Colour.** Android 12 and later take the wallpaper's scheme (Material You); older versions use the Squirmy purple seed `#5B439E` (Tonal Spot, 2025 spec). Light and dark follow the system. `<ContentScheme artwork={…}>` recolours a page from its cover (Content variant, seeded from the cover's ThumbHash). Read roles with `useM3Colors()`. The shared `useColors()` palette maps onto the same roles on Android, so screens not yet redrawn sit in the scheme too.
- **Type.** Google Sans Flex, bundled (SIL Open Font License 1.1). `<Text variant="titleMedium">` or `typeStyle(role)`; every role has an `…Emphasized` twin. Text grows with the system font size.
  - Emphasis is for the thing to look at first: page titles (`AppBarTitle`, displaySmall or headlineMedium), entity names (an album, playlist or artist), Now Playing's song title and section headers (`SectionHeader`, titleLarge) are emphasized; body text is not. A small top app bar's title is regular, unless it is the collapsed form of the page's own emphasized title.
  - Emphasized display, headline and titleLarge are semibold (600), a step past Compose's medium: Google Sans Flex at 500 reads as regular beside 400 at those sizes. Emphasized titleMedium, titleSmall and labels are bold; emphasized body is medium. Never set `fontWeight` on a `Text` with a role: pick the emphasized role.
- **Copy.** Android labels are sentence case ("Per song", "2 seconds", "Delete playlist"). Shared strings are written in Apple's title case for iOS, so the settings vocabulary (`SettingsList.tsx`), `ChoiceDialog`, dialog buttons and auth titles pass them through `sentenceCase` (`src/dialogButtons.ts`), which lowers only known plain words and never a sentence's first word or a quoted name. Add a word there rather than forking a string; a label it cannot reach takes a `Platform.OS === 'android'` variant where it is defined.
- **Icons.** Material Symbols Rounded (Apache 2.0), outlined, filled when selected. App code keeps SF Symbol names: the map in `src/ui.tsx` translates them, and `androidIcons.test.ts` checks every used name has a glyph. Android idiom wins over a literal translation: `ellipsis` draws `more_vert` (⋮, the only overflow glyph on Android) and `square.and.arrow.up` draws `share`, never Apple's `ios_share`.
- **Selection and likes.** A selected item in a menu, a chip or the navigation bar sits on `secondaryContainer` with `onSecondaryContainer` content; `tertiary` is for accents, never for selection. A liked heart is filled in `primary` of the scheme it sits in: the app's scheme in chrome (mini-player, search, library), the cover's scheme on a page recoloured by `ContentScheme`.
- **Sliders.** One slider: Expressive's (`Slider`), for Now Playing's volume, the device picker's and playback speed. A setting on an ordered scale (Crossfade) is a `ChoiceItem` with `stops`: a dialog with a stepped slider and the choice in large type, applied with OK, instead of a long radio list.
- **Shape, motion, elevation.** `shape`, `motion` (Reanimated springs: `spatial` for position and shape, `effects` for colour and opacity), `elevation` and `state` (state-layer opacities) in `src/material/tokens.ts`.
- **Haptics.** `haptics.toggleOn`, `segmentTick` and the rest, from Android's own haptic constants.

## Components

Import from `src/material`:

| Need | Component |
| --- | --- |
| Actions | `Button` (filled, tonal, outlined, text, elevated; XS–XL; toggle; `busy`, `destructive`), `IconButton`, `ButtonGroup`, `ConnectedButtonGroup`, `SegmentedButtons`, `Fab` |
| Rows and blocks | `ListItem` (1–3 lines, or wrapping freely with `supportingLines={0}`; leading icon, cover or avatar), `ListGroup`, `SectionHeader`, `Card`, `Chip`, `MaterialShape` (a cookie, clover or burst behind a hero's mark) |
| Page chrome | `TopAppBar` with `AppBarTitle` and `useAppBarScroll` (small, medium and large flexible bars that collapse on the UI thread; `collapseAt` hands a page's own title over to a small bar as it scrolls away), `SearchBar`, `NavigationBar` |
| Overlays | `MenuSheet` (entries marked `quick` become a row of `QuickActions` at its top), `DropdownMenu` with `MenuAnchor` (titled groups, scrolls when long, opens at the current choice, the selected item in `secondaryContainer`), `Dialog` (destructive buttons in `error`), `ChoiceDialog` (a radio list, or a slider with stops for an ordered scale), `BottomSheet` |
| Forms | `TextField` (outlined or filled, floating label, supporting and error text, a counter towards `maxLength`, multiline, a trailing button such as a password's show/hide; `background` is the colour its label's notch is cut from), `useKeyboardInset` |
| Controls and progress | `Switch`, `Slider`, `LoadingIndicator`, `LinearProgress`, `CircularProgress` (wavy or flat) |

There are no snackbars or toasts (`noToasts.test.mjs`).

**Confirmations.** Shared code asks with `showAlert(title, message, buttons, options)` from `src/dialog`, which takes `Alert.alert`'s arguments. iOS shows the system alert; Android shows the Material dialog from `DialogHost` in the root layout: the Cancel-style button dismisses, the last other button is the confirm button at the end, a `destructive` one is drawn in `error`, Title Case labels become sentence case (`sentenceCase` in `src/dialogButtons.ts`), and back answers Cancel. Never call `Alert.alert` in Android code.

**Settings pages.** `src/account/SettingsList.tsx` is the vocabulary of Settings, Downloads, Your uploads and Storage: `SettingsPage` (a large top app bar), `SettingsSection` (a heading, one segmented group and small print), `SwitchItem`, `ChoiceItem` (the value as supporting text, a `ChoiceDialog` to change it), `ValueItem`, `ActionItem` and `SettingsEmpty` (an empty page's cookie-shaped mark, headline, explanation and an optional outlined action, centred on the page). Downloads leads with what downloads take, then what is free of the phone's total; a storage segment too small to see keeps a few dp so its legend dot has a place in the bar.

**Forms and the keyboard.** Edge to edge, the window no longer resizes for the keyboard and `KeyboardAvoidingView` measures the wrong frame. Pad a form's page by `useKeyboardInset(scrollRef)`, which also scrolls the focused field and the room under it above the keyboard. Sheets (`presentation: 'formSheet'`) move above the keyboard themselves.

## Collection pages

Albums, artists, playlists, Liked Songs and the other song pages share one Android chrome (`src/library/PageChrome.tsx`; iOS keeps `PageChrome.ios.tsx`):

- The page is recoloured from its cover with `ContentScheme`, once, and the cover's colours stay behind the whole page: a gradient fixed to the screen, `primaryContainer` at the top and still a tint at the bottom (an artist's page is one even tint, which the picture's foot fades into). The tint keeps to the surface's side of the tone scale (85 or lighter in a light theme, 30 or darker in a dark one), so a dark cover never darkens a light page. Rows are see-through over it. Its colours are mixed over the surface, so it is opaque and is the page's only background, and it is drawn once into a hardware layer rather than shaded again on every frame of a scroll.
- The header puts the cover (about a third of the width, `largeIncreased` corners) beside an emphasized title, the credit in `primary`, and the details, so six to eight songs show under it on a phone. A playlist's description sits right under that block. A built-in list without a cover (Liked Songs) shows its symbol in a `MaterialShape` instead of a gradient tile. As the page scrolls, the block drifts up slower than the list, shrinks a little and fades: Expressive's flexible header.
- A small top app bar stays over the page. It fills with the backdrop's top colour as soon as content goes under it, and shows the page's title once the header has gone. Its actions are the page's: the heart, the download (a ring fills around it as it goes) and ⋮, as standard icon buttons, the heart and a finished download filled in `primary`.
- There is no Play or Shuffle button: a collection plays and shuffles from ⋮, a bottom sheet with a header, a quick row of Play, Shuffle, Play next and Add to queue, and grouped list items. A song's sheet has the same quick row (`quick` on `RowAction` and `MenuChoice`, split off with `splitQuick`; a lone quick entry stays in the list). Reordering, sharing and the audio format live in ⋮ too, before a destructive last item (`headerActions.ts`). A menu item marked `featured` (a smart playlist's Edit rules) is also a tonal button under the header.
- One song row everywhere (`songListRows.tsx`): React Native only, 64 dp (56 dp numbered without a credit), a filled heart when liked, `PlayingBars` on the playing row, a ripple, long-press for the menu, and Android swipes: towards the end plays next, towards the start adds to the queue, or removes the song from a playlist you can edit. Until a cover decodes, the row shows the cover's own colour, and a long list fetches the covers of the next 40 rows ahead of the screen (`SongListPage.tsx`), so a first fling shows covers, not blanks.
- Reordering a playlist swaps the app bar for a contextual one ("Reorder songs", close and Done; back finishes too) and draws every row with a remove (`xmark`) and a drag handle at its end (`ReorderRows.tsx`). A held row lifts (elevation level 3, 3 % larger), follows the finger on the UI thread, scrolls the list near its edges and settles on a spring.
- Track options, credits, track info, add to playlist and name playlist are Compose bottom sheets (`TrackSheets.tsx`), routed as transparent modals so they open above Now Playing too. Compose sheets take no taps until they have settled open: a sheet opens under the finger that opened it, and a second tap on ⋮ would otherwise land on whichever row had just slid under it, such as Remove from library. A sheet on its way out lets touches through its window to the page, and its window goes as soon as it has (not with its route, a moment later), so a tap on the next ⋮ is not lost on an invisible scrim. Both are a patch to `@expo/ui`'s `ModalBottomSheet`, which Android therefore builds from source (`expo.autolinking.android.buildFromSource` in `apps/mobile/package.json`) rather than taking the prebuilt module. The smart playlist editor is a full-screen dialog: an opaque bar with close and Save, each rule's field and condition side by side.

The tab shell (`src/material/shell/MaterialTabs.tsx`) is expo-router's tabs with the navigation bar and a docked mini-player card above it; Now Playing grows out of the card. Tab switches fade through; pushes and pops use the shared axis X (the page slides 30 dp and cross-fades over 400 ms on the emphasized curve).

Home, Library and Search share their chrome from `src/library/MaterialTab.tsx`:

- The page title sits on the app bar's row, beside its actions or the account avatar (`TabTitle inline`, with `tabBarEnd` leaving room for them). The bar is clear at the top, fills with `surfaceContainer` and takes over the title in small type within the first 16 dp of scroll. A page pushed inside a tab (a Library category) keeps the large title under its back arrow.
- Filter chip rows (`FilterChips`, with titled groups such as Search's "Words in songs") scroll the selected chip into view.
- Library has no FAB. New playlist is an icon button at the start of the sort row on the Library and Playlists filters, as on iOS.
- Search's search view grows from the search bar to the full width with a back arrow, recent searches and the scope chips; All is a chip like the others. Once rows scroll under the pinned search bar, it takes the scrolled colour and a hairline edge.
- Search never blanks while it waits. The rows on screen (recents and genres, or the last answer) stay, faded to half on an effects spring, under a linear progress bar, and cross-fade back when the answer comes (`heldSearch`). Skeleton rows show only when there is nothing to hold. A scope with no results offers Search everything.
- Offline, a wifi-off icon button sits in each tab's app bar and page bar (`OfflineMark`); it opens a dialog that says what still plays, with the way to Downloads.

The queue in Now Playing (`src/player/QueuePage.tsx`) reorders by dragging a row's handle or holding the row. The held row lifts onto a `surfaceContainerHigh` card at elevation level 4, grows 3 % on the spatial spring and settles back to its new place on the same spring. Its rows are 64 dp, as the app's song rows, and a song still loading holds a tonal square where its cover goes. A heading is its title and then either a text button (Clear) or a song count, never both. Scrolled up into the history, the history's heading (with its own Clear, or Previous from's) stays pinned at the top on the backdrop's own colour there, and Back to Up next takes a slot of its own under the list, so it never covers a row.

## Back

Predictive back is on (`android.predictiveBackGestureEnabled`), and back closes the topmost thing first:

1. Compose sheets, dialogs and menus are their own windows and take back before the app.
2. Overlays inside a page take it next. Now Playing shrinks with the finger through `PredictiveBack`; its queue and lyrics (back returns to the player), Search's search view and an album in Your uploads use `SystemBack` (`src/systemBack.tsx`).
3. A pushed stack screen follows the finger: it shrinks to 90 %, moves to the edge with rounded corners over the page below, and pops on release or settles back on cancel. A form sheet such as the account sheet shrinks with the gesture. This lives in the `react-native-screens` patch (`ScreenStackPredictiveBack.kt`), because version 4 has no predictive back on Android.
4. Library and Search go back to Home.
5. At Home's root `AppBackPolicy` turns React Native's own back callback off, so Android shows its back-to-home preview and leaves the app.

The account sheet replaces itself with Settings, Downloads, Your uploads or the Sign in a TV sheet rather than pushing them, so back from those reveals the app, not the account sheet. A form sheet's scroll area (`SheetFrame` in `src/SheetUI.tsx`) stops short of the gap the system keeps above a full-height sheet, so its last line is never cut off at the bottom.

## Now Playing

Android's Now Playing is `src/Player.tsx` (iOS keeps `src/Player.ios.tsx`). It is rendered inside the tab shell rather than at the root, so sheets pushed from it (the song menu, the device picker) present above it. The page takes the cover's scheme through `ContentScheme`; the play button (`player/PlayPauseButton.tsx`) morphs between a circle while paused and a rounded square while playing, filled in `primary` in Now Playing and the mini-player alike; Sleep timer and Playback speed are bottom sheets from the top bar (`player/PlaybackSheets.tsx`). The sleep timer's lengths are two connected button groups and its ends (the song, the album) a short list; playback speed applies as it is chosen, with 0.5× among its presets.

- **Hierarchy.** The emphasized title (headlineMedium) and artist have the heart and the ⋮ menu beside them, as on iOS. Previous and next are tonal pills with filled 32 dp glyphs either side of play. The volume is the scrubber's thin line in `onSurfaceVariant` (`player/VolumeSlider.tsx`), so the song's progress stays the line to look at. The bottom row is lyrics, where it plays and the queue.
- **Backdrop.** One full-height vertical gradient in the cover's own colours, its top, middle and bottom as they sit on the cover (from the ThumbHash), each at a tone the page's text (4.5:1) and controls (3:1) read on in light and dark (`player/backdrop.ts`). Being vertical, its colour at a height is the same across the page, which a pinned heading takes.
- **Lyrics and queue.** They swap with the artwork by Material's fade through (out over 90 ms, in over 210 ms from 92 %), the artwork flying to the compact header. With either showing, the volume steps aside for more rows; the queue is mounted, hidden, once the player settles open so its first showing is immediate. The lyrics always reach the bottom of the screen: while the transport shows, they fade into the page's colour under it, and when it fades away nothing is laid out again; the sung line then sits lower, about a quarter of the way down. The line after the sung one is sharp at about half brightness. The word-timed highlight never draws text in `'transparent'`, which Android's text takes for no colour and draws black.
- **The song menu** from Now Playing leads with Track info, Go to album and Go to artist, without Play (`player/nowPlayingMenu.ts`).
- **Predictive back** rounds the page's corners from the gesture's first move as it shrinks it towards the mini-player.

Three native views in `modules/now-playing/android` carry what JavaScript should not do per frame:

- `WavyBar`: the wavy progress and scrubber. Given a position clock it keeps time itself, waving on every frame only while playing and otherwise redrawing once per pixel of progress. The mini-player uses it flat.
- `PredictiveBack`: while enabled, it takes the back gesture and reports its progress, so Now Playing shrinks with the finger and settles open or closed.
- `OutputSwitcher`: the system's output picker (Bluetooth and other outputs) on Android 14 and later, as a row in the device picker.

## React Native or Compose

`@expo/ui`'s Jetpack Compose components are real Material 3 Expressive, but each `Host` is a native view with its own composition. The switch, slider, loading indicator, progress indicators, dialog and bottom sheets are Compose; everything that can appear in a scrolling list is React Native, with Android's native ripple as its state layer. Never put a Compose `Host` in the rows of a long list (a settings group with a few switches is fine): measured in a release build, pushing a page of 100 rows with a Compose switch in each made its worst UI-thread frame about 158 ms against about 20 ms with a React Native control, and flinging a long list of them dropped more frames.

## Performance

Animations run on the UI thread (Reanimated shared values or the native driver), never from React state per frame. Rows are memoized `ListItem`s without shared values. Measure jank in a release build with `adb shell dumpsys gfxinfo <package> framestats`, not under Metro. Every full-screen layer costs each frame of a page that moves: Now Playing's cover-coloured backdrop is one gradient, and the previous song's gradient is drawn only while the new one fades in (two full-screen gradients doubled its frame times on an emulator). Animate transforms and opacity, not layout: the lyrics no longer resize as the transport hides. A view that stays put is still redrawn on every frame of a scroll over it: a full-screen gradient behind a collection page added about a quarter to the raster work of each frame of a fling, so it is drawn once into a hardware layer (`renderToHardwareTextureAndroid`; a full-screen layer is about 10 MB of GPU memory while the page is on screen). An emulator without a host GPU rasterises in software (SwiftShader): it magnifies fill costs, and its frame times swing with the host's load, so alternate the builds over several rounds and compare the emulator's host CPU time per frame as well as the jank.
