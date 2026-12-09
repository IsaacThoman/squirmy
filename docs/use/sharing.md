# Sharing music

A share link is a public page for an album, a playlist or a song. Anyone you send it to can open it in a browser without an account: they see the cover, the title, the artist and the songs with their lengths, and can listen as far as the server allows.

## Making a link

- **Web app.** Choose **Share…** in the **⋯** menu of an album (on its page, its card or a search result), a playlist (on its page or a search result) or a song (in any song list, the queue or **Now Playing**). A right-click on an album's or playlist's card, or on the song in the player bar, offers it too, and so does the [search box's commands](./web.md#search-and-commands) for the song playing. Pick how long the link works (**1 day**, **7 days**, **30 days** or **Until I revoke it**), choose **Create link**, then **Copy**.
- **iOS and Android apps.** Choose **Share** on an album's or playlist's page, or in a song's menu. Pick how long the link works, and the share sheet opens with the link in it.

The link looks like `https://music.example.com/s/…`. Copy it when it is made: the server keeps only a fingerprint of it, so it cannot show you the same link again. If you lose it, make a new one.

You can share any album or song on the server, your own playlists, and other people's public playlists. When the admin turns sharing off, the apps stop creating public links. A phone can still share the item’s name.

## What people see

- The page shows what the item holds **now**. A shared playlist follows your changes: songs you add appear on the page, songs you remove leave it.
- Songs the server has no file of are listed as **Not available** and do not play. Nothing is fetched for people opening a link.
- If [explicit content](./web.md#explicit-content) is off for you (your own setting or an admin's), explicit songs are listed as **Not available** on your links and do not play.
- Depending on the server, a song plays as a **30-second preview**, in full, or not at all. The page says which.
- Nothing about you is on the page: not your name, not the playlist's description, and nothing else from the server's library. A playlist shows only its name and its songs.

## Managing your links

In the web app, open **Settings → Share links**. Each link shows what it points at, when it was made, when it expires and how often it was opened. **Revoke** closes the link and prevents further audio requests. A browser can still play audio it already received. Each account can have up to 500 links. Revoke unused links to make room.

A link also stops working when it expires, when a shared playlist is deleted or (for someone else's playlist) made private, when your account is disabled or deleted, and while the admin has sharing turned off. Every link that does not work shows the same page: "This link doesn't work". Expired links stay listed for 30 days, marked **Expired**, then disappear.
