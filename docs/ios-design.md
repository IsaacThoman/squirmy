# iOS design system

The iPhone and iPad app is drawn in Apple's current design language: Liquid Glass, introduced in iOS 26 and tuned in iOS 27. The bar is Apple's own apps, Apple Music first: moving between it and Squirmy should not feel like a drop in craft. Squirmy keeps its own identity: monochrome surfaces, one purple accent, album art doing the colour, short literal copy.

Nothing here reaches Android, which has its own [Android design system](android-design.md), or the Apple TV app (`src/tv/`). iOS code goes in the `.ios` file of a platform pair, or behind `Platform.OS === 'ios' && !Platform.isTV` where a file is shared.

## Two layers

- **Glass is for the controls that float over content**: the tab bar and the mini-player in it, navigation bar buttons and toolbars, sheets, menus, popovers, alerts and the few floating controls. Content is never glass: rows, tiles, headers, artwork and lyrics sit on the page.
- **Never glass on glass.** A button inside a sheet or a toolbar group takes the container's glass, not its own.
- **The system draws the glass.** Use a system component (the native tab bar, native headers and sheets, system menus) or SwiftUI's glass (`glassEffect`, the `glass` and `glassProminent` button styles, `GlassEffectContainer` for neighbours that merge). Never imitate it with a blur and a tint: only system glass follows Reduce Transparency, Increase Contrast and the user's Liquid Glass setting in iOS 27.
- **Scroll edge effects stay off.** iOS 26's edge effect is off on every scroll view (`modules/scroll-edges`), and nothing imitates it with a fade or a blur. Where content would collide with something floating over it, fix the layout instead: nothing important parks where it slides under the clock.

## Colour

Surfaces and chrome are monochrome. Album pages and Now Playing take their colour from the cover; glass over them picks it up by itself, so it is never tinted by hand.

**The accent rule.** Purple marks only:

- selection (a checked choice, the selected segment),
- switches that are on and sliders' fills,
- the one prominent button on a screen (`glassProminent`, or `borderedProminent` before iOS 26),
- links and text buttons,
- liked hearts, filled, everywhere: lists, collection pages on artwork colour, Now Playing, the queue.

Never "See all", icons in chrome, section headers, the mini-player's text, decorative symbols in a row or an empty state. Over a cover's backdrop the accent is white (black in Light), as Apple's is, except the liked heart.

**Tokens** (`useColors()`, `src/theme.ts`; the iPhone and iPad values):

| Token | Dark | Light | For |
| --- | --- | --- | --- |
| `background` | `#000000` | `#FFFFFF` | Pages |
| `text` | `#F5F2FF` | `#211B2D` | Primary text |
| `muted` | `#A9A2B4` | `#625A70` | Secondary text, footers, values |
| `quiet` | `#938B9F` | `#6C627A` | Tertiary text |
| `accent` | `#8B74F2` | `#5B439E` | See the accent rule |
| `onAccent` | `#FFFFFF` | `#FFFFFF` | A prominent button's label |
| `liked` | `#8B74F2` (`#CBC1FF` over a cover) | `#5B439E` (`#523C94` over a cover) | A liked heart, in lists and native cells (the lists' theme) alike |
| `danger` | `#FF8F87` | `#C42B2B` | Destructive actions, failures |
| `stroke` | `#FFFFFF22` | `#30213B26` | Separators, outlines |
| `surface`, `chip`, `overlay` | | | Fills under controls |

Dark's accent is a purple a white bold label reads on (3.6:1) that also reads on black as a link (5.9:1); the lavender it replaced, with dark text, looked like a disabled button. `theme.test.ts` pins these contrasts. Over a cover, `ArtworkSurface` swaps in client-core's `artworkText`, and `liked` takes its cover value: the pale purple keeps 4.5:1 over any backdrop white text reads on, where the plain accent fell to 2:1. Increase Contrast moves every token a step further from its background.

**A page's colour from its cover** (`pageBackdrop`, `src/backdrop.ts`, behind album, playlist, mix and Top Songs pages and the artwork viewer): one hue, never a blend of several. The hue is the one most of the cover's colour is (OKLCH, each pixel weighted by its chroma, so a small vivid spot doesn't outweigh a large field), at a lightness and chroma held per appearance (`pageTone`): deep in Dark (L 0.29, chroma at most 0.075), pale in Light (L 0.90, at most 0.06), shaded a little (±0.035) where the cover is lighter or darker. Its chroma follows the cover's average, so a gray cover makes a gray page. Dark yellows, ambers and limes turn brown or olive, so a dark page prefers another hue of the cover to them and keeps them near gray (chroma 0.024). Every pixel stays inside client-core's `backdropBand`, so white (or black) text keeps the contrast `backdrop.test.ts` pins, and Increase Contrast holds it further (`contrastHold`). A list with no cover of its own (Liked Songs, an empty playlist) sits on a neutral gray. Now Playing draws its own colour fields (`src/player/backdrop.ts`); Android and the TV keep client-core's blurred backdrop.

**Now Playing is a dark stage** in both appearances, as Apple Music's is: its fields are deep shades of the cover's colours (`fieldBands`, `src/player/colorField.ts`: OKLab lightness 0.22 to 0.32, chroma up to 0.1, so a red cover makes a red stage), the text white with vibrant secondary text, the liked heart the pale purple (`darkArtwork.liked`). `ArtworkSurface dark` forces the dark palette, and a native container (`DarkStage`, `modules/now-playing`) forces dark on the glass, menus and lists inside, so Lyrics and Queue match. The mini-player and the glass that grows out of it keep the system's appearance; the status bar turns light while Now Playing covers the screen, and back as soon as it starts to close. With Increase Contrast the fields go darker and calmer (white text at 8:1 or more, the liked heart at 7:1, `colorField.test.ts`).

**Covers** are pictures: an album's art, a playlist's first four covers as a mosaic (`mosaicCovers`), or its one cover when it has fewer. Liked Songs is its heart in white on one flat purple (`likedCoverTone`), as Apple's Favorite Songs is one colour and its star.

**Made covers** are for lists nobody drew a cover for: a mix, Top Songs, a Home section's songs, and a playlist or Recently Played with no covers yet (`madeCover`, `src/library/madeArt.ts`; `MadeCoverView` in `modules/lists`). The list's name sits top left in white bold, over one colour taken from its first cover (`artTone`, `src/backdrop.ts`: that cover's main hue at OKLab lightness 0.42, chroma at most 0.11, 0.085 for warm hues, with white text kept at 4.5:1). Up to three of its covers sit in a row along the bottom. A list with no covers gets a deep neutral (`blankTone`) and no row. The cover is the same in light and dark appearance, as a picture is. One album's printed cover never stands for a mix, and no list gets a gray tile with a symbol. The page header wears the same cover under the page's own title.

Fixed colours outside the palette are for content, not chrome: genre cards, swipe actions (`swipeNext`, `swipeQueue`).

**Genre cards** (Search's landing, `GenreGridView` in `modules/lists`) are a strip of the genre's covers over a solid band in their colour (`artTone`), with the genre's name in white bold on the band. The name never sits on the art itself, so a pale cover can't wash it out.

## Copy

- **Apple's capitalisation.** Title case for labels: buttons, menu items, settings rows, navigation titles, section headers, tab names ("Add to Playlist", "Minimize When Scrolling", "Try Again"). Sentence case for sentences: footers, messages, the line under an empty state's title.
- Shared action titles are sentence case (Android's); iOS menus pass them through `menuTitle` (`src/native/menuEntries.ts`), which capitalises only the menu vocabulary and leaves a title with a name in it alone ("Go to deadmau5"). Add a word there rather than forking a string.
- One sentence per footer. Details move into the setting they explain.
- Literal and short: say what happens ("Downloaded and cached music still plays"), never a slogan.
- Home's title is "Home", the tab's name.
- **No developer language** on a user's screen: no build hashes, no `localhost` or port, no internal names. The account sheet shows the server's host, and a server built from source says "Development build" rather than its commit. Real features keep their plain names: Settings says that others on the server, and in other music apps connected to it, see what you're playing.
- **Names the server makes** read as titles: a daily mix is its label and "Mix" ("Indie Folk Mix", `mixTitle`, from the server's "Mix 3 · Indie Folk"), and Home's section names and the pages they open are title case ("Most Played", "New on This Server"). A name the user wrote stays as written; a new custom mix takes its starting point's name in title case.

## Chrome

- **Tab bar.** The native tab bar (`NativeTabs` in `app/(tabs)/_layout.tsx`): Home, Library, then Search as the system's search tab (`role="search"`), in the bar on iOS 27. On the iPhone it minimizes as a page scrolls down, as Apple Music's does (`minimizeBehavior="onScrollDown"`). **Settings → Tab Bar → Minimize When Scrolling** turns that off for a bar that never moves (`src/tabBarMinimize.ts`, kept on the device). Every tab's page drives it: `modules/scroll-edges` tells the page which scroll view is its own (`setContentScrollView`), so React Native scroll views and the native lists minimize it like a system list. A page that appears at its top (pushed, or gone back to) or jumps there (a new Library category) brings a minimized bar back full.
- **Mini-player.** The tab bar's bottom accessory (`src/player/MiniPlayerContent.ios.tsx`), drawing no background of its own. Full: the artwork, the title with the artist under it when it fits, play/pause and next. Inline, beside a minimized bar: the artwork, the title and play/pause. No device button, no heart, no progress bar: those are in Now Playing. A tap opens Now Playing, which grows out of its artwork; a swipe skips. Its text is the plain text colours, never the accent. Its glyphs stay fixed in size; the title follows Dynamic Type up to the accessory's height.
- **Top bars.** Buttons in the top corners are glass circles (icons) or capsules (text), 44 points, grouped when they belong together, in SF Symbols. Overflow goes behind one ⋯. Related buttons share one glass capsule (`BarButtons`): the Library's ＋ (New Playlist, New Mix), Downloads, search and ⋯ (Sort By and View As, each choice checked) are one group, as Apple Music's Library bar is. Bar glyphs are plain symbols, never `.circle.fill` ones: the glass is already the circle. A pushed page's search button sits in its nav row. The account button is the user's initial on a gray circle (`AccountButton`), not glass.
- **Scrolled pages.** Every browse page has a top bar of its own (`src/library/topBar.tsx`, geometry in `topBarLayout.ts`): a band in the page's own colour from the screen's top to under its buttons, a clipped copy of the artwork backdrop on a collection page. It comes in only as the page's content reaches it, so at rest nothing shows, and content scrolls under its hard edge; there is no fade and no blur, as scroll edge effects stay off. The inline title (17-point semibold, centred between the buttons) is fully in by the time the top of the page's own title reaches the band's foot (`titleReveal`), so the large title, the band and the inline title are never all on screen with half a title clipped under the band. An artist's name, over the banner's foot, fades out as the band fades in over it, so it never sits half under the band. Root pages (Home, Library) use the large-title layout: their buttons in a 44-point row under the status bar that stays put, the large title under that row. On native lists the band and title are overlay slots revealed by the list itself, so scrolling runs no JavaScript.
- **Search.** The system's stacked search bar under a large "Search" title (`SystemSearchBar`, `src/library/SystemSearchBar.tsx`, on `react-native-screens`' header search bar). The scopes are a filter menu in the toolbar beside the title, in sections (kinds, then "Words in Songs": Lyrics and Credits), a plain symbol drawn prominent, in the accent, while a scope other than Everything is on; it stays reachable while the field is focused. The title and the field sit on the content margin (`SidebarMargins.swift` gives every tab's navigation bar the page's 22-point margin). Before typing, the page is the browse landing (recently viewed, then genres); while the field is focused and empty it shows only recent searches, as Apple Music does. Offline, it searches what's on the device and says so over the results ("On This iPhone").
- **Sheets.** System sheets with detents and the inline navigation title. A sheet sets no background or corner radius: at a partial height it is inset glass, concentric with the screen; at full height it is opaque. ✕ (or Cancel) closes it, a prominent ✓ confirms where there is something to confirm. Content is inset-grouped. A sheet with edits in it asks before it closes on a swipe or ✕ ("Discard Changes?"); the custom mix editor opens full height and asks this way. One level of sheet: push inside a sheet rather than stacking a second one. Playback Device pushes Listen Together and Join with a Link inside itself. A single name to type (Rename, New Playlist) is an alert with a field, not a sheet. Each footer explains the one setting above it, so a setting with a footer is last in its section or alone. On iPad, Account and Settings are page sheets (`modal`): react-native-screens' form sheet does not tell its content its height there, and the form's end drew past the sheet.
- **Alerts.** System alerts and confirmation dialogs (`showAlert`, `src/dialog`), anchored to the button that asked when there is one. The window's tint is the accent (`setWindowTint`, `modules/menus`), so an alert's buttons and a text field's cursor are purple, not the system blue.
- **Edit mode.** While a playlist is reordered, the page's back button gives way to ✕ (Cancel), which puts the songs back in their old order, and a prominent ✓ (Done) keeps the new one. The iPhone's tab bar and mini-player step aside, as in Photos' and Mail's select modes, so no drag handle is under them (`useHideTabBarWhile`, `src/tabBarHidden.ts`).

## Browse

- **Home.** "Home" in the large title's 34-point bold under the bar row, which holds the offline mark and the account button. Jump Back In, untitled, is two rows of small covers with one line of title each (`compact` tiles, `src/library/recentGrid.ts`); the rails below share one tile size. Server section titles show in title case (`headingTitle`, `src/library/headingTitle.ts`, which leaves names as written), with a muted "See All". A title never wraps: "Because You Listened to" names the artist beside it in the muted caption style, and the server's music is "Recently Added" (its page too). Tiles have one line of title and one of subtitle (two each from the xxxLarge text size; `iosTileLines`), and an artist's round tile has no "Artist" caption (a pinned one keeps it after its pin, which never stands alone; an artist's row in the list view, captionless, centres its name).
- **Library.** The title is a menu of categories, each with its symbol. Pins are a section of their own, "Pinned", over the rest, without a pin glyph on each (the section says it); sort and view are in the bar's ⋯; Mixes lists "Your Mixes" over the day's "Made for You", so a mix just made is first, and says "No Mixes" only when there are neither. The view menu offers the grids and the list with their symbols, the one in use checked. From the largest standard text size (xxxLarge) the grid has two columns so titles wrap (`wrapGridScale`); at the accessibility sizes the collections are rows.
- **Search results.** Everything found is a "Top Result", then a section of each kind (Songs, Artists, Albums, Playlists) in the order of its best match, each with a "See All" that turns on that kind's scope (`resultGroups`, `src/library/searchGroups.ts`). The Top Result's cover is twice the others'. Only rows among mixed kinds (the Top Result, Recently Viewed) say their kind ("Song ·"). A scope other than Everything is named over the results as a section title, with "All Results"; an empty one offers "Search Everything". The last results stay while new ones load (faded, and hidden from VoiceOver, only when the new ones take more than 0.3 s, so typing doesn't pulse or lose VoiceOver's place), under any new search and across a scope change from Everything; the spinner shows only when a search takes a moment and there is nothing to keep, and a first search keeps the landing page until then, so the page never blanks between the two.
- **Collection headers** (`AlbumMetadata`, `src/library/AlbumMetadata.tsx`), cover on the left: the title in 24-point bold; who under it in regular weight (the artist, with a chevron when it opens their page; a playlist's owner, left out when it is the viewer's own; a mix's artists), two lines at most; then what it is, small and semibold in the secondary colour ("Dream Pop · 2024 · FLAC", "Playlist · Updated today", "Mix · Updated today"). The block is centred against the cover. The song count and length are under the songs.
- **Native browse cells** (`modules/lists/ios/BrowseCells.swift`): section titles in Title 2 bold, captions and row text in the system text styles, scaled with Dynamic Type; titles truncate at their end, never their middle; a tile's title wraps onto a second line from xxxLarge. A song row's title takes a second line where the heart and ⋯ leave it too little room for one. A tile under the viewer's own playlist says "Playlist", not their name. Separators are the palette's `stroke`, so Increase Contrast strengthens them.

## Menus

System menus and context menus, opened from the button or row they belong to, so they grow out of it. Short lists of choices are menus, not pages of rows.

- **Sections, in a fixed order**: play (Play, Play Next, Add to Queue, Shuffle), library (the heart's Save to Library, rating, Download, Add to Playlist, the wantlist, pins), share, go to (album, artist, Similar Songs, Credits, Track Info), edit (Rename, Edit Mix), then destructive, last and red (Remove from Playlist, Remove Download, Block Song, Block Artist, Delete Playlist). Unblocking sits last too, not red.
- **Never reversed.** Every menu keeps its order when it opens upwards from the bottom of the screen (`menuOrder(.fixed)`, `preferredMenuElementOrder = .fixed`).
- **One symbol per entry**, never two entries with the same one: Block Song is ⊘, Block Artist `person.slash`; the wantlist is a bookmark, not the rating's star. A submenu's current choice is checked, without a symbol each (a rating's stars).
- **No scrolling** for a normal song menu: what doesn't fit belongs in the page or a sheet. At the accessibility text sizes the rows of three become one entry per line, each with its name, and the menu scrolls.
- **A choice made in the menu stays in it**: Share is a submenu of how long the link works, followed by the system share sheet, never an alert asking first. The share sheet's preview shows the item's name, its artist, and its cover.
- **A tile's long press is its page's ⋯** (Play, Shuffle, Play Next, Add to Queue, Share, Pin), never a lone Open: a tap opens it already.
- **Library membership is ＋ and ⊖** (`plus`, `minus.circle`), as Apple Music's Add to Library: the heart is the row's and Now Playing's button.
- **Now Playing's ⋯ leads with the song**, since its play actions are already on screen: one row of symbols (Save to Library, Download, Add to Playlist, Share), then a plain list (Go to Album, Go to Artist, Credits, Track Info, Similar Songs, Add to Queue, Playback Speed and Sleep Timer with their setting under them while one is set; no Play, as the play button is on screen), then Block as one red submenu (Unblock, not red, when the song or artist is blocked): three groups, no names under symbols (`nowPlayingMenuEntries`, `src/player/playerMenu.ts`; `useNowPlayingMenu`). The queue's playing song has the same menu. No album or artist name under Go to: they are on screen. At the accessibility text sizes the row of symbols becomes full-width labelled rows, and the menu scrolls.

Build menus from data: `trackMenuEntries` for a song's actions and `rowMenuEntries` for a collection's (`src/native/menuEntries.ts`) make the sections, titles and symbols. `ActionMenu` (`src/native/ActionMenu.tsx`) draws them in SwiftUI, the native lists in UIKit (`ListMenus`, `modules/lists`), a page's ⋯ in Expo UI (`AlbumNavButton`). An entry's id is its shared action's, so the TV and Android, which build their own menus from the same actions, never change with iOS's.

## States

One empty, error and offline state: SwiftUI's `ContentUnavailableView` (`EmptyState`, `src/library/States.ios.tsx`), a symbol, a title in title case, one sentence, and at most one prominent button with an optional plain one under it ("Try Again"). The symbol is the system's gray, never the accent. A page that failed (`PageError`, `src/ScreenError.tsx`) is the same view, with its back button.

- **Blocked actions** use the same view: Delete Account on a server that doesn't allow it, or for its only admin, says why, with a button to the web admin page where there's something to do there.
- **Loading** is one treatment: a skeleton in the destination's shape, as many tiles as are likely (a genre's album count), or the system spinner where there is no shape to show yet. The Library tab, drawn only once first chosen, shows its title and buttons in place until then (`LibraryPlaceholder`), so its first frame is never bare.
- **Offline**: a crossed-out Wi-Fi symbol beside the page's title or back button (`OfflineBadge`). It is a button: it says what still plays and leads to Downloads. A collection with anything on the device (downloaded, or in the streaming cache) stays lit. One that can't play offline dims its art, never its text, and says "Unavailable" under its title (the offline mark says why). Home's rails and the Library list what plays first. In Now Playing a song that can't play offline keeps its artist line; a small capsule beside the times says "Not Available Offline" in place of the format.

## Shape, type and spacing

- **Concentric corners.** A shape inside another keeps the same centre for its corner: its radius is the outer radius minus the inset between them. `radii` (`src/theme.ts`) is the one scale: covers softly rounded and less so the smaller they are (Now Playing's and a page's 12, beside a title and tiles 8 to 9, rows 5), cards 12, rows 10.
- **Type.** San Francisco through the system text styles, so every label follows Dynamic Type up to the accessibility sizes. Titles are bold; supporting lines are the secondary label colour, not a smaller weight.
- **Lists.** Section headers in title case, never all capitals. Separators start under the title, not at the screen edge.
- **Collection headers** keep the cover on the left and the text on the right on album, playlist and mix pages. No Play or Shuffle buttons on collection pages: play from a song or the ⋯.

## Wide windows

Layout follows the window's width, never the device: an iPad in a narrow Split View gets the iPhone's pages, and the iPhone's pages don't change.

- **Sidebar.** On iPad the tab bar can turn into a sidebar (`sidebarAdaptable`). Docked beside a landscape window, the sidebar takes its room from the page: `useSidebarInset` (`src/tabChrome.ts`) measures it and `BrowseRoutes` pads each tab's pages clear of it, giving them the width left (`ContentWidth`, `src/library/contentWidth.ts`). Anything that sizes itself from the window inside a tab reads `useContentWidth()` instead. UIKit gives the views beside a docked sidebar no leading margin, so a tab's navigation bar (Search's title and field) takes its trailing margin on that side too (`SidebarMargins.swift`, `modules/scroll-edges`).
- **Collection pages** from 700 points wide (`collectionColumns`, `src/library/regularLayout.ts`): a column on the left with the cover over the title, metadata, buttons and description, scrolling on its own, and the songs on the right, no wider than 760 points. Not at the accessibility text sizes, where the single column reads better.
- **Artist pages.** The banner grows with the width but stops at 62% of the window's height, and its focal point moves up as the band gets wider, so a portrait's face stays in frame (`heroBannerHeight`, `heroFocus`). Top Songs and Similar songs split into columns of at least 400 points (`songColumns`).
- **Now Playing.** The artwork stops at 640 points, and the transport with it. In a landscape window wider than 900 points the artwork sits in the left half with the title and controls beside it (`tabletSideBySide`, `src/player/layout.ts`); opening Lyrics or Queue folds them back under the artwork. In a regular-width window (700 points and wider) the type and controls grow with it: the title 28 points, the artist 22, the times 15, a larger play button and skip glyphs; the queue's rows take the text two sizes up.
- **Readable widths.** Rows of text stop at a readable width rather than stretching across the window (`readableTrailing`): Home's songs and the Library's rows and songs, their titles' See All with them. Search's results and recent searches stop at the same readable width. Home's rails fill the pane with whole tiles of about 180 points rather than a phone's. Grids add columns rather than growing covers, Search's genres among them (`genreColumns`). Forms and sheets are already at the sheet's width.

## Motion and haptics

- Presentations grow from their source: pages from a tile with the zoom transition, menus and sheets from their button, Now Playing from the mini-player.
- Every animation can be interrupted and follows the finger. Reduce Motion swaps movement for a cross-fade.
- Now Playing's backdrop drifts slowly: four soft fields of the cover's colours, moved by Core Animation on the render server, so it costs the app nothing while idle (`ColorField`, `modules/now-playing`). It holds still under Reduce Motion and while Now Playing is closed, and is one flat colour under Reduce Transparency. Paused artwork shrinks with a spring.
- Haptics only where Apple's apps use them: selection changes, a toggle, a snap into place, a completed drag.

## Accessibility

- Every control has a VoiceOver label and the right trait, and custom rows expose their actions as accessibility actions.
- Hit targets are at least 44 by 44 points.
- **Increase Contrast** visibly changes the app, not only the system's glass (`palettesFor`, `src/theme.ts`, from Darker System Colors): secondary and tertiary text at 7:1 or more, separators and fills about twice as strong, the accent a step further from the background, the artwork palette's secondary text stronger, and a cover's backdrop held further from its text (`contrastHold`, `src/backdrop.ts`).
- **Reduce Transparency** makes the system's glass opaque by itself; the app's own floating fills (`floating`) turn opaque with it.
- `useAccessibilityLook()` gives both to anything that draws on its own; `useColors()` and themed styles already follow them, and the native lists take them through the palette in their props.
- **Dynamic Type** reflows before it truncates: wrap, then stack. At the accessibility sizes a sheet row's value goes under its title (`SheetRowLabel`, `SheetPickerRow`), so no title breaks mid-word. The tab accessory and the search field scale with it.
- Text and controls keep their contrast on every backdrop, light and dark.
