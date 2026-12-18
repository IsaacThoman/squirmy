# Keyboard shortcuts

Press **?** outside a field, menu or dialog to see the web app's shortcuts. **Settings → About** lists the main ones. Turn off **Settings → Appearance → Single-key shortcuts** to disable letter and punctuation shortcuts in this browser. Space, arrows and Ctrl or ⌘ combinations still work.

## Anywhere

These work on every page once you are signed in. Use Cmd (⌘) on a Mac and Ctrl elsewhere.

| Key | Action |
|---|---|
| Ctrl+K or ⌘K | Open [search and commands](./web.md#search-and-commands), or close it |
| Ctrl+F or ⌘F | Open search and commands. Pressed again while it is open, it is the browser's own Find |
| Ctrl+B or ⌘B | Fold or open the sidebar, or toggle the drawer on a phone |
| Ctrl+, or ⌘, | Open **Settings** |

## Player

These work anywhere in the app, as long as the focused element does not use the key itself: a text field keeps its arrows and Space, a slider keeps its arrows, anything in a list (the queue and its history, a track list, the lyrics), a menu or a grid keeps its arrows, a focused button or link keeps Space, and an open dialog (Settings, say) keeps them all; Now Playing and the floating queue, parts of the player, do not. With Ctrl, Alt or Cmd held, these keys are left to the browser.

| Key | Action |
|---|---|
| Space | Play or pause |
| ← | Seek back 5 seconds |
| → | Seek forward 5 seconds |
| Shift+← | Previous song |
| Shift+→ | Next song |
| ↑ | Volume up (5%) on the device that is playing |
| ↓ | Volume down (5%) on the device that is playing |

Play, pause, seeking and skipping need something in the session. While you follow someone else’s [listening session](./web.md#listening-together), the host controls playback. Your volume, mute and view shortcuts still work. The volume keys change the volume of whichever device plays, so they work as a remote too. Browsers and operating systems with media keys also control the player through the Media Session API while this tab plays.

## Letter keys

One key each, with no Ctrl, Alt or Cmd. They work anywhere but where letters are typed or pick something: a text field, a menu, a list of options (the search box's results) and a dialog other than Now Playing. Held down, a key acts once.

| Key | Action |
|---|---|
| M | Mute, or give the device that plays its volume back |
| S | Shuffle on or off |
| R | Repeat: off, all, one, off again |
| L | Save the song playing to your library, or remove it |
| Q | Show or hide the queue (on a phone, Now Playing's queue) |
| Y | Show or hide the lyrics |
| / | Open search and commands |
| ? | List every shortcut |

On larger screens, Q and Y switch between the queue and lyrics in the side panel. On phones or while [Now Playing](./web.md#playing-music) is open, these keys control its queue and lyrics instead.

## Now Playing

The player keys and the letter keys work here too.

| Key | Action |
|---|---|
| F | Go into [full screen](./web.md#playing-music), or leave it |
| Escape | Leave full screen; otherwise close Now Playing |
| Enter | In full screen, on the screen itself: play or pause |
| ← / → | In full screen, on the transport: move to the button before or after |
| Q / Y | In full screen: leave it for Now Playing's queue or lyrics |

In full screen, while the controls are hidden, the first key only brings them back. A right-click on the cover, there and in Now Playing, opens the song's menu; while it is open, Escape and the letters belong to the menu.

## Search and commands

Open the [search box](./web.md#search-and-commands) with Ctrl+K or ⌘K. When you type a music search, Enter defaults to the best current result. If no result is ready, it opens **See all results** with what you typed. To run a command, select it or start with `>`.

| Key | Action |
|---|---|
| ↑ / ↓ | Move through results, places and commands. Faded results from an earlier search are skipped |
| Enter | Open the highlighted result or place, play a song on its own, or run the highlighted command |
| `>` first | Search commands only, as in `>shuffle` |
| Escape | Close the search box |

## Search and Downloads pages

| Key | Action |
|---|---|
| Enter after typing in the field | On **Search**, open or play the best current match. On **Downloads**, play the first playable match |
| ↓ in the field | Focus the first result, skipping disabled downloads |
| ↑ / ↓ on a result | Move between results. ↑ from the first returns to the field |
| Home / End on a result | Go to the first or last result loaded |
| Enter on a result | Open or play it |
| Escape in the field | Clear the search |

When you're offline and **Search** has no cached matches, Enter after typing opens **Search downloads** if available, keeping your words. In **Settings → Downloads**, Escape clears the search first. Press it again to close Settings.

When you use an input method to compose text, it handles the arrows, Enter and Escape in search fields.

## Song lists

You can select songs in albums, playlists, mixes, Liked Songs, an artist's top songs, your songs and the upcoming queue. In Search and the queue a click plays a song, so use Ctrl-click (⌘-click) or Shift-click to select.

| Key | Action |
|---|---|
| Click | Pick a song (with a mouse; a tap plays it) |
| Ctrl-click or ⌘-click | Add a song to what is picked, or take it out |
| Shift-click | Pick every song from the last one clicked to this one |
| ↑ / ↓ | Move focus between songs. In the queue, move the song itself, even into the next list at either end |
| Shift+↑ / Shift+↓ | Pick the songs from the first one picked to the one above or below |
| Ctrl+A or ⌘A | Pick every song in the focused list, or the last list used when focus is on the page |
| Escape | Let go of the songs picked |
| Double-click | Play a song |
| Context menu key, or Shift+F10 | Open the focused song's menu (the picked songs' menu, when it is one of them) |

## Sidebar

| Where | Key | Action |
|---|---|---|
| The sidebar's right edge, focused with Tab | ← / → | Make the sidebar narrower or wider |
| The sidebar's right edge, focused with Tab | Enter | Fold the sidebar, or open it again |
| The open drawer, on a phone | Escape | Close it |

## Fields and other places

| Where | Key | Action |
|---|---|---|
| Library, On this server or Find in playlist | Escape in the field | Clear the search |
| Settings → Playback, **This browser's name** | Enter | Save the name |
| Admin folder picker, path field | Enter | Open the typed path |
| Admin server settings, a text field | Enter | Save the value |
| The pop-out player's window | Space | Play or pause |
