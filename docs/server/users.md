---
description: Manage accounts on your Squirmy server. Approve sign-ups, assign roles, restrict explicit content, and set up Subsonic app passwords.
---

# Users and permissions

Manage accounts, roles, sign-up approvals, explicit content restrictions, and Subsonic app passwords. Everyone can play the server's collection while keeping their own saved library, uploads, playlists, history, and sessions.

## The first admin

> Complete first-time setup before exposing a new server to the internet. Until the first account exists, every web page opens the setup wizard.

The first account is an admin with every permission. Squirmy always keeps at least one active admin: the last active admin cannot be demoted, disabled, or deleted.

## Roles and permissions

| Capability | Member | Admin |
| --- | --- | --- |
| Browse, search, play, save, create playlists | Yes | Yes |
| Library folders, review queue, organize, users, settings, jobs | No | Yes |
| **Can upload music** ([Adding music](./adding-music.md)) | If granted | Always |
| **Can fetch missing music** ([Music providers](./acquisition.md)) | If granted | Always |

Granted permissions appear as **Upload** and **Fetch** badges in **Admin → Users**.

## Explicit content

Users can turn explicit songs off in **Settings → Library → Allow explicit content** ([Web app](../use/web.md)).

To enforce it for an account—such as a child's—an admin enables **Turn off explicit content** in **Admin → Users → Manage → Edit…** (or when adding the user). Explicit content is locked off across every device and Subsonic app (**No explicit**). Turning it off restores the user's own choice.

When off, explicit songs appear gray, cannot play or stream, and are omitted from search, queues, mixes, Autoplay, and Subsonic apps. A known clean version plays instead when available, and in listening sessions that device sits out explicit tracks. Status comes from file tags (`ITUNESADVISORY`, MP4 `rtng`, `EXPLICIT`) or Deezer; untagged MusicBrainz-only songs count as clean.

## New accounts

Anyone who can reach the server can sign up with a username and password from **Create an account** on web, iOS, or Android (no email required; Apple TV only signs in).

Choose the sign-up mode under **Admin → Server settings → Accounts → New accounts**:

| Mode | What happens |
| --- | --- |
| **Need approval** (default) | Account signs in to a waiting screen showing your **Message while waiting** until approved. |
| **Open** | Creates a Member account immediately (without upload or fetch permissions). |
| **Off** | Hides sign-up; admins add users manually. |

[Single sign-on](./authentication.md) follows the same rule for new users, and disabling password sign-in also disables password sign-up.

### Approving sign-ups

Pending users appear under **Admin → Users → Waiting for approval** (oldest first) and cannot access the library, playback, or apps until approved:

- **Approve…**: Assign role and upload/fetch permissions. On web and iOS, their waiting screen opens the app automatically.
- **Deny**: Deletes the pending account.

### Adding users manually

Choose **Add user** in **Admin → Users** to create an account immediately (username, optional display name and email, password of at least 8 characters, role, and permissions). Only admins can set email addresses, which [single sign-on](./authentication.md) uses for matching.

## Managing and deleting accounts

From a user's **Manage** menu in **Admin → Users**:

- **Edit…**: Update display name, email, role, permissions, and explicit content restriction.
- **Reset password…**: Sets a new password, signs the user out everywhere, and deletes their app passwords.
- **Disable account…**: Signs the user out everywhere, deletes app passwords, and blocks sign-in until **Enable account**.
- **Delete account…**: Permanently removes the account.

> Deleting an account cannot be undone. It signs the user out everywhere and removes their sessions, app passwords, API tokens, passkeys, 2FA, SSO links, shares, likes, ratings, playlists, history, wantlist, settings, and devices. Uploaded music stays in the shared library (listed without an uploader in **Admin → Uploads**).

Users can delete their own accounts under **Settings → Account → Delete account** (or the waiting screen) unless **Admin → Server settings → Accounts → Let people delete their accounts** is off. Self-deletion requires confirming with their password (or username for passwordless SSO accounts) plus a 2FA code if enabled, and clears local iOS downloads and cache. The last active admin must promote another admin first.

Changing your password signs out other devices and deletes app passwords. For sessions, 2FA, passkeys, and SSO, see [Sign-in and security](./authentication.md). Behind a proxy, set `TRUST_PROXY` for per-client sign-in rate limits ([Reverse proxy](./reverse-proxy.md)).

## App passwords

[Subsonic apps](./subsonic.md) use dedicated app passwords under `/rest`—account passwords do not work there, and app passwords cannot sign in to Squirmy's apps.

1. In the web app, open **Settings → App passwords → Create**.
2. Name it after the app and confirm with your password (or a sign-in from the last 10 minutes if passwordless).
3. Copy the password—it is shown once.

Revoke any password to sign out that single app (up to 50 per account).
