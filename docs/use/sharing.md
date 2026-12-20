---
description: Share a Squirmy song, album, or playlist with a public link. Let guests listen in a browser without an account and revoke access at any time.
---

# Share music

Create public share links for albums, playlists, or songs so anyone can view the tracklist and listen in a browser without an account.

## Creating a share link

- **Web app**: choose **⋯ → Share…** on an album, playlist, or song (or right-click a card or the player bar, or run the share command from the search palette). Pick an expiration (**1 day**, **7 days**, **30 days**, or **Until I revoke it**), click **Create link**, and click **Copy**.
- **iOS and Android**: tap **Share** on an album or playlist page or in a song's menu, choose an expiration, and share from the system sheet.

Links look like `https://music.example.com/s/…`. **Copy the link right away**: the server cannot display the same URL again afterward, so if you lose it, make a new one.

You can share any album or song on the server, your own playlists, and other users' public playlists. Each account can hold up to **500 links** (revoke unused links to make room). When an admin disables sharing, public links are unavailable (phones can still share the item's title).

## What recipients see

Visitors see a public page with cover art, title, artist, year, and tracklist with durations.

- **Live playlist updates**: shared playlists reflect songs you add or remove as you edit them.
- **Playback**: depending on server policy, songs play as **30-second previews**, in **full** (at **High** quality), or not at all (**off**). The page states which applies.
- **Privacy**: nothing about your account appears—no usernames, no playlist descriptions, no file paths, and no access to the rest of the library.
- **Unavailable and explicit songs**: songs without files on the server appear as **Not available** and are never fetched on demand. If the server holds multiple copies, the link plays the version its creator picked. Links follow the creator's explicit content setting: when off for the creator, explicit songs show as **Not available** and won't play; when on, explicit songs play marked **E** (visitors have no separate switch).

## Revoking links

Open **Settings → Share links** in the web app to see each link's target, creation date, expiry, and view count. Click **Revoke** to disable a link immediately and block further audio requests (audio already buffered in a browser can finish playing).

Links also stop working when they expire (expired links stay listed as **Expired** for 30 days), when a shared playlist is deleted or (for someone else's playlist) made private, when the creator's account is disabled or deleted, or while sharing is turned off server-wide. Every inactive link shows "This link doesn't work".

## For server admins

Manage sharing under **Admin → Sharing** (or server settings; see [Configuration](../server/configuration.md)):

- **Share links** (on by default): turning this off immediately stops every link ("This link doesn't work") and hides Share options without deleting existing links—turning it back on restores them. Revoking a link permanently disables that specific link.
- **What a shared page plays** (default: **previews**):
  - **Previews**: server-cut 30-second MP3 clips cached in `<data>/previews/` for a week after last play; visitors cannot retrieve audio past 30 seconds.
  - **Full**: full songs at **High** quality, transcoded as needed for the browser (see [Playback](../server/playback.md)).
  - **Off**: shows the tracklist with no playback.
- **Explicit content**: disabling explicit content for a user (see [Users and access](../server/users.md)) immediately marks explicit tracks **Not available** on all of their existing and future links.
- **Admin → Sharing → Every link**: lists all links on the server with creator, expiry, and open count, and lets you **Revoke** any link.

Behind a reverse proxy, set `TRUST_PROXY` so public rate limits track each visitor's IP address rather than the proxy (see [Reverse proxies](../server/reverse-proxy.md)).
