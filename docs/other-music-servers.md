---
description: Connect the Squirmy app directly to Navidrome, Subsonic, OpenSubsonic, Jellyfin, Plex, or Emby and play your existing music and playlists.
---

# Playing from other music servers

Squirmy can play music directly from OpenSubsonic, Subsonic, Jellyfin, Plex or Emby. You can keep the music and playlists where they are. The phone connects directly to the server you choose. You don’t need to run Squirmy alongside it.

If you already run Squirmy, choose **Squirmy** to keep shared playback sessions, Listen Together, uploads, Apple Watch pairing and other server features. The [OpenSubsonic server guide](./server/subsonic.md) covers the opposite direction, connecting another player to a Squirmy server.

## Connect on a phone or tablet

1. On first launch, open **Server Type** and choose **OpenSubsonic**, **Jellyfin**, **Plex** or **Emby**. If you’re already signed in, open **Account → Add Account** first.
2. For Plex, you can skip the address and [link your account](#plex). Otherwise enter the server address, including a reverse proxy path if there is one. For example, enter `https://music.example.com/navidrome`. A bare address uses HTTPS. For a server using plain HTTP on your home network, include `http://` and its port. Prefer HTTPS because credentials and music travel over this connection.
3. Choose **Continue** and sign in using one of the methods below. If the server offers more than one music library, select one. To keep another library in the account switcher, add the account again and choose that library.

### Navidrome and other Subsonic servers

Choose **OpenSubsonic** for either API. Use the username and password accepted by the server’s Subsonic interface. Some servers issue separate app passwords. Choose **Use an API Key** if your server issues OpenSubsonic API keys and supports identifying the user from a key. Squirmy’s own `/rest` interface accepts both an app password and an API key.

The phone stores the key or password in secure storage. Password sign-in needs the password again to calculate a salted token for each request. The client does not retry a failed sign-in using a plaintext password in the URL.

Select **All Music Folders** to browse all folders together, or choose one to limit Library browsing. The main Search tab asks the whole Subsonic server for results. This lets servers with on-demand search return music outside the indexed library.

### Jellyfin

Enter your Jellyfin username and password, or choose **Use Quick Connect**. Leave the password blank if your server allows passwordless access. On a device where you're already signed in to Jellyfin, open Quick Connect and enter the code displayed by Squirmy. If Quick Connect is disabled, return to password sign-in. The phone keeps the Jellyfin access token after sign-in.

### Plex

Choose **Link with Plex** to get a short code. Enter it at [plex.tv/link](https://plex.tv/link) and approve Squirmy. Return to the app and select your Plex Media Server. If it has several addresses, choose an HTTPS address reachable from this device. A local address may only work on your home network. Choose a music library when prompted.

To connect directly, enter your Plex Media Server address, such as `http://192.168.1.20:32400`. Enter its `X-Plex-Token` in **Plex token**. Keep the token private. Leave it blank only if the server already permits unauthenticated access from this device. Never enter your Plex account password in the token field.

### Emby

Enter your Emby Server address, such as `http://192.168.1.20:8096`. Use your local server username and password. Leave the password blank only if the server allows it. The phone saves the server access token. If you use Emby Connect, ask your server administrator for the local account details.

## Listening

| In the app | What happens |
| --- | --- |
| Home, Library and Search | Browse the selected library and open albums, artists, genres and playlists. The server determines which music you can access. Large Subsonic song lists use server order. |
| Hearts | Save to Subsonic stars or Jellyfin and Emby favorites. On Plex, a heart sets five stars and removing it clears the rating. Songs rated four or five stars appear in Liked Songs. Enable **Star Ratings** in Settings for Plex or Subsonic. |
| Playlists | Create, rename, edit and delete playlists where permitted. Plex smart playlists are read-only. Plex and Jellyfin may discard repeated copies of a song. Emby playlist visibility is managed on the server. |
| Playback | The queue, shuffle, repeat, sleep timer and playback controls work on this device. Listening activity goes to the selected server. Use that server to configure onward scrobbling. |
| Lyrics | Now Playing displays lyrics supplied by the server. Tap a timed line to seek to it. Plain lyrics have no time positions. |
| Similar songs | Results depend on the server, its plugins and the seed. Jellyfin Instant Mix can include music from other libraries you can access. |
| Downloads | Download songs, albums, playlists or Liked Songs when the server allows it. Open **Library → Downloads** to see what is ready. The app keeps available lyrics with downloaded tracks. |

Give a download time to finish before disconnecting. You can play it after quitting and reopening the app without a connection. The phone queues favorites and listening activity for reconnect. Playlist edits need a connection. Keep the same account selected to access its downloads.

Open **Account** to switch between servers. Each account keeps its own queue, downloads, settings and cached pages. Server playlists can span libraries. Switching back restores the queue paused. Signing out keeps the files for the next sign-in. To clear an inactive account and its files, use **Settings → Storage**.

## Web app

Choose **Other music servers** on the sign-in screen. Choose a server type, then link Plex or enter the full address and sign in. Browser credentials last for the tab session. Reloading requires signing in again. Downloads saved for offline playback in that browser are scoped to the account. A cold start offline requires the phone app.

The browser contacts the music server directly. Its administrator must allow CORS from the exact origin serving the web app. Use HTTPS for both sites. A Squirmy installation serving the web app also needs the music server’s origin in [SQUIRMY_MUSIC_ORIGINS](./server/configuration.md). For **Link with Plex**, also include `https://plex.tv` and make sure the exact Plex server origin you select is allowed. A server on the same origin can use a different path. Enter the final server address to avoid redirects. Squirmy does not proxy credentials through its server.

## Compatibility

The adapters have been exercised against Navidrome 0.65.0, Squirmy’s OpenSubsonic interface, Jellyfin 10.11.11 and 12.4.0, Plex Media Server 1.43.6 and Emby Server 4.9.3.0. Server versions differ in authentication, transcoding, permissions and metadata. A server that does not return lyrics or similar songs cannot supply them to the app. These connections cover music playback. Video libraries, remote server administration and server-specific plugins are outside this integration.
