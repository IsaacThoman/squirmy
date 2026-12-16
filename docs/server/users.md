# Users and access

Everyone can play the server’s collection. Each person’s library holds their saved music, their uploads and their playlists. They can include the whole collection under **Settings → Library**. Listening history, wantlists and playback sessions belong to each account. This page covers the first admin, new accounts and approving them, roles and permissions, deleting accounts, and app passwords.

## The first admin

The first account, created in the setup wizard on first start, is an admin with every permission. Until it exists, every page of the web app shows the setup wizard, so do the setup before exposing a new server to the internet.

The server always keeps at least one active admin: the last one cannot be demoted, disabled or deleted.

## Roles and permissions

| | Member | Admin |
|---|---|---|
| Browse, search, play, like, make playlists | yes | yes |
| Library folders, review queue, organize, users, server settings, jobs | no | yes |
| **Can upload music** ([uploads](./adding-music.md#uploading)) | if granted | always |
| **Can fetch missing music** (through an [acquisition provider](./acquisition.md)) | if granted | always |

Shown as the **Upload** and **Fetch** badges next to a user in **Admin → Users**.

## Explicit content

Each person can turn explicit songs off for themselves in **Settings → Library → Allow explicit content** (see [Explicit content](../use/web.md#explicit-content)). For an account that should never hear them, such as a child's, an admin turns on **Turn off explicit content** in the user's **Edit…** dialog (or when adding the user). The account then has explicit content off on every device and in Subsonic apps, its own switch shows off and can't be turned back on, and the user is marked **No explicit** in the list. Turning the admin's switch off again leaves the person's own choice.

With explicit content off, explicit songs are gray and never play: the server leaves them out of the queue, mixes and Autoplay, search, Home's **Most played** and **Rediscover**, and Subsonic answers, and refuses to stream them (`explicit_not_allowed`), whatever an app asks. In someone else's [listening session](playback.md#listening-together) their device sits out the host's explicit songs and plays along again from the next one. A known clean version of a song (same artist and title, marked clean) is shown and played in its place. What counts as explicit is the file's advisory tag (`ITUNESADVISORY`, MP4 `rtng`, `EXPLICIT`), else Deezer's flag for the song; songs neither marks play for everyone. MusicBrainz has no such flag, so music identified only through MusicBrainz and untagged counts as clean.

## New accounts

Anyone who can reach the server can sign up with a username and a password, from **Create an account** on the web app's sign-in page or the iOS or Android sign-in screen. No email address is needed. Apple TV only signs in; make the account on a phone or in a browser first.

**Admin → Server settings → Accounts → New accounts** decides what happens next:

| Choice | What a new account gets |
|---|---|
| **Need approval** (the default) | It is signed in but waits. It sees your **Message while waiting**, and can sign out or delete itself, until you approve it. |
| **Open** | A member account, without upload or fetch permissions, that can listen at once. |
| **Off** | Nobody can sign up; the sign-in pages offer no sign-up. Add people yourself. |

[Single sign-on](./authentication.md#who-gets-in-and-as-whom) follows the same choice for someone the provider lets in who has no account here yet. While [password sign-in is off](./authentication.md#turning-password-sign-in-off), signing up with a password is off too.

Write the **Message while waiting** for people you don't know yet: how to reach you, or what you need from them before you let them in. It shows on their waiting screen, and changes there as you save it.

### Approving people

People waiting are listed first in **Admin → Users**, under **Waiting for approval**, oldest first, with when they signed up.

- **Approve…** asks for their role and whether they **Can upload music** and **Can fetch missing music**. Their waiting screen opens the app on its own as soon as you approve, on the web and in the iOS app.
- **Deny** deletes the account. While new accounts are open or need approval, they can sign up again.

Until it is approved, an account can read only its own account and the server's name and settings for sign-in. Everything else answers `pending_approval`: the library, playback and streaming, settings, app passwords and API tokens, [Subsonic apps](./subsonic.md) (error 50), and hosting a [Listen Together session](./playback.md#listening-together). Guest links work independently of accounts.

### Adding people yourself

**Add user** makes an account at once: set a username, an optional display name and email, a password (at least 8 characters), the role and permissions, and pass the password on. They can change it in **Settings → Account**.

## Managing accounts

Each user's **Manage** menu in **Admin → Users** has:

- **Edit…**: display name, email, role, permissions and [explicit content](#explicit-content). The email address lets [single sign-on](./authentication.md#who-gets-in-and-as-whom) find the account; only admins set it.
- **Reset password…**: sets a new password, signs them out everywhere and deletes their app passwords, so whoever had the account keeps nothing that still works.
- **Disable account…**: signs them out everywhere, deletes their app passwords and blocks sign-in until **Enable account**.
- **Delete account…**: deletes the account and everything only it had (see [Deleting accounts](#deleting-accounts)). The shared library stays.

## Deleting accounts

People can delete their own accounts from **Settings → Account → Delete account** on the web and in the iOS app, and from the waiting screen. They confirm with their password, or, for an account made by single sign-on without one, by typing their username; with [two-factor authentication](./authentication.md#two-factor-authentication) on, also with a code from their authenticator app or a recovery code. The iOS app also removes the account's downloads and streaming cache from that phone.

Deleting an account, by its owner or by an admin, signs it out everywhere and removes its sessions, app passwords and API tokens, passkeys, two-factor settings, single sign-on links, share links, likes, ratings, playlists (with their collaborators), listening history, wantlist, settings and devices. Music the person uploaded stays in the library, and **Admin → Uploads** lists it without an uploader. Nothing brings a deleted account back.

The last active admin cannot delete their account; make someone else an admin first. **Admin → Server settings → Accounts → Let people delete their accounts** is on by default. Turned off, only admins can delete accounts, and the delete screens say to ask one.

## Signing in and sessions

Sessions last 180 days and renew while in use. **Settings → Security** lists where you are signed in and signs any of them out, and turns on [two-factor authentication](./authentication.md#two-factor-authentication); admins see and end anyone's sessions from **Manage → Sign-ins and security…**. See [Signing in and security](./authentication.md). Changing your own password (**Settings → Account → Change password**) signs out your other browsers and apps and deletes your app passwords; make new ones for your Subsonic apps afterwards. (API clients can send `keepAppPasswords: true` to keep them.)

Sign-in allows 20 attempts a minute per address. Wrong passwords are also counted per username: 5 a minute from one address (IPv6: one /64), 10 from one IPv6 /48, and 30 from all addresses together. Past one of these, that username waits out the minute from there, while the account can still sign in from elsewhere. The 30-a-minute ceiling does not apply to addresses the account signed in from in the last 30 days (since the server last started). Correct sign-ins never count. At most two password checks run at once; when many are waiting, sign-in answers `busy` for a moment. Subsonic apps have no lockout: app passwords cannot be guessed, so a valid one is always accepted. Behind a reverse proxy, set [`TRUST_PROXY`](./reverse-proxy.md#what-trust-proxy-does) so the limits apply to the real client address.

## App passwords

App passwords are for [Subsonic apps](./subsonic.md), which need a password of their own. They work only on the Subsonic API under `/rest`; they cannot sign in to the web app or the iOS app, and your account password does not work in Subsonic apps.

1. In the web app, open **Settings → App passwords** and choose **Create**.
2. Name it after the app that will use it ("Symfonium on my phone"), confirm with your account password, and choose **Create**. If your account has no password, use a session opened in the last ten minutes.
3. Copy it. This is the only time it is shown.

The list shows when each was created and last used. **Revoke** signs that one app out without touching anything else. An account can hold 50 app passwords; revoke unused ones to make more. Squirmy also remembers the 100 most recently used devices per account and forgets older ones. App passwords are stored encrypted with the server secret, because Subsonic's login scheme needs the original text.
