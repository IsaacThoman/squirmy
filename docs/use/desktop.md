---
description: Listen to your music on macOS and Windows with the Squirmy desktop client. Connect to any Squirmy Server or compatible OpenSubsonic, Jellyfin, Plex, or Emby server.
---

# Desktop app (macOS and Windows)

The **Squirmy** desktop app is a native client for macOS and Windows that connects to any **Squirmy Server**—on the same computer, on your local network, or over HTTPS—as well as OpenSubsonic, Jellyfin, Plex, and Emby servers.

::: info Client vs. Server
**Squirmy** is the player client you listen with. It does not host your library or run a database on its own. To host your music on macOS, Windows, or Linux, install [Squirmy Server](/server/desktop) or run it [with Docker](/server/quick-start).
:::

## Installing

Download the latest release from [GitHub releases](https://github.com/IsaacThoman/squirmy/releases):

- **macOS:** download `Squirmy-<version>-macOS-arm64.dmg` (Apple Silicon) or `Squirmy-<version>-macOS-x64.dmg` (Intel), drag **Squirmy.app** to **Applications**, and open it.
- **Windows:** download `Squirmy-<version>-Windows-x64-Setup.exe` (or `Squirmy-<version>-Windows-arm64-Setup.exe` on Windows on ARM) and run it. The installer sets up Squirmy per user with no admin prompt.

## Connecting to a server

When you first open Squirmy, choose how to connect:

1. **Discovered on this network:** Squirmy automatically finds Squirmy Servers advertising over Bonjour (`_squirmy._tcp`) on your local network, including a server running on the same computer (**This computer**).
2. **Server address:** enter your server's address (`https://music.example.com` for remote servers, or a local address like `http://192.168.1.10:4747` on your LAN).
3. **Saved servers:** servers you have signed in to stay listed so you can switch back in one click.
4. **Other music servers:** connect directly to OpenSubsonic, Jellyfin, Plex, or Emby servers (see [Other music servers](/other-music-servers)).

Before signing in, check the address below the server name. Choose **Change server** to go back and pick a different one.

To switch servers later, open the **Account** menu → **Switch server…**, open **Settings → Desktop → Switch server…**, or choose **Switch Server…** from the app menu (press `Alt` on Windows). Your sessions are stored per server in your OS keychain (Keychain on macOS, DPAPI on Windows).

## Desktop features

The desktop client includes everything in the [web app](/use/web)—gapless playback, 10-band and parametric EQ, smart crossfade, synced lyrics, custom mixes, offline downloads, and Connect—plus native desktop integration:

- In **Settings → Appearance**, choose a [background color and artwork style](./web.md#backgrounds). Squirmy remembers your choices on this computer. Choose **Off** under **Artwork backgrounds** to keep the same background on albums and in Now Playing.
- **Native Mini Player:** open a compact, always-on-top floating window (`⌘⇧M` on macOS, `Ctrl+Shift+M` on Windows, or the pop-out button in the player bar) that stays synchronized with the main window and remembers its screen position.
- **Background playback:** keep listening when you close the main window (**Settings → Desktop**). Reopen Squirmy from the Dock on macOS or the system tray on Windows, or choose **Quit** to exit completely.
- **Native media controls:** hardware media keys work while Squirmy is in the background. On macOS, playback integrates with the menu bar, Dock menu, and Now Playing; on Windows, hover the taskbar icon for Previous / Play-Pause / Next controls or right-click the system tray icon.
- **Start at login:** launch Squirmy automatically when you sign in to your computer (**Settings → Desktop → Start at login**). Music does not start playing automatically.
- **Automatic updates:** signed macOS and Windows (`x64`) builds check for updates in the background and download them automatically. Choose **Check for Updates…** from the app menu (press `Alt` on Windows) or **Settings → Desktop → App updates** anytime, and restart when ready (Squirmy asks before interrupting active local playback).

## Keyboard shortcuts

| Action | macOS | Windows |
|---|---|---|
| Play or pause | `Space` | `Space` |
| Previous / next song | `⇧←` / `⇧→` | `Shift+Left` / `Shift+Right` |
| Search and commands | `⌘K` | `Ctrl+K` |
| Toggle Mini Player | `⌘⇧M` | `Ctrl+Shift+M` |
| Settings | `⌘,` | `Ctrl+,` |
| Show or hide sidebar | `⌘B` | `Ctrl+B` |
| Full screen | `⌃⌘F` | `F11` |

Press `?` anywhere in the app (or choose **All keyboard shortcuts** in **Settings → Desktop**) for the full list.

## Where client data lives

Desktop client preferences, saved server list, and encrypted credentials are kept separately from Squirmy Server so both apps can run side by side on the same machine:

| OS | Client data directory |
|---|---|
| macOS | `~/Library/Application Support/Squirmy Desktop` |
| Windows | `%APPDATA%\Squirmy Desktop` |
