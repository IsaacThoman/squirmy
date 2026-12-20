---
description: Set up passkeys, two-factor authentication, or OpenID Connect single sign-on for Squirmy. Pair devices and manage active sessions.
---

# Sign-in and security

Configure sign-in methods, sessions, device pairing, two-factor authentication, passkeys, and single sign-on across Squirmy's web, mobile, TV, speaker, and Subsonic apps. For roles and account management, see [Users and permissions](./users.md).

## Sign-in methods

| Method | Web app | iOS and Android | Apple TV | Subsonic apps |
| --- | --- | --- | --- | --- |
| Username and password | Yes | Yes | Yes | No |
| Password + authenticator code ([two-factor](#two-factor-authentication)) | Yes | Yes | Yes | No |
| [Passkey](#passkeys) | Yes | [Associated iOS builds](#ios-associated-domains) only | No | No |
| [Single sign-on](#single-sign-on-openid-connect) (OIDC) | Yes | Yes | No | No |
| [Device pairing](#device-pairing) (TV, Watch, Speaker) | Approve | Approve | Sign in | No |
| [App password](./users.md#app-passwords) | No | No | No | Yes |

## Sessions

Sessions last 180 days and renew while used (stored in an `httpOnly` cookie on web and the system keychain on mobile; tokens are hashed server-side, and Squirmy never looks up IP locations externally).

- **Users**: Review and end sessions under **Settings → Security → Where you're signed in** (**Sign out** or **Sign out everywhere else**). App passwords are managed separately under **Settings → App passwords**.
- **Admins**: Manage any user's sessions under **Admin → Users → Manage → Sign-ins and security…**.

Changing your own password signs out other devices and deletes app passwords. An admin resetting a password or disabling an account signs the user out everywhere and deletes app passwords and passkeys.

## Device pairing

Apple TV, Apple Watch, and [Squirmy speakers](./speaker.md) sign in by pairing with an existing session.

> Only approve pairing requests you started. Verify the eight-character code, device name, IP address, and account before confirming.

1. Start pairing on the device to display a locally generated QR code (using `PUBLIC_URL` if set) and an eight-character code valid for 10 minutes.
2. Approve from a browser, iOS, or Android session signed in with a password, 2FA, passkey, or SSO (API tokens and Subsonic app passwords cannot approve):
   - **Apple TV / Apple Watch**: Use **Account → Sign in a device** on mobile, scan the QR code, or visit `/pair` on the web. ([Apple Watch](../use/watch.md) auto-approves when Squirmy is signed in on its paired iPhone.)
   - **Speaker**: Use **Settings → Security → Add a speaker** on the web, **Account → Sign in a device** on mobile, or scan the QR code on its status page.

Each code works once, and signing out the approving session before redemption cancels it. Paired devices appear in **Where you're signed in** and can be signed out independently.

### LAN discovery

Set `SQUIRMY_LAN_DISCOVERY=true` and restart the server to advertise its direct HTTP port as `_squirmy._tcp` over Bonjour for Apple TV, Apple Watch, and speakers (off by default; enable only on a trusted LAN). Discovery is independent of `PUBLIC_URL`; enter HTTPS URLs manually if preferred.

mDNS requires multicast across the network. Bridged Docker networks usually block it—use host networking where supported or enter the server address manually.

## Two-factor authentication

Two-factor authentication adds a six-digit code from any standard TOTP authenticator app (1Password, Bitwarden, Google Authenticator, Authy, etc.) to password sign-ins on web, iOS, Android, and Apple TV.

### Turning it on

1. Open **Settings → Security** and choose **Turn on** next to **Authenticator app**.
2. Confirm your password, scan the locally generated QR code (or enter the setup key), and enter the current six-digit code.
3. Save the ten one-time **recovery codes** (shown once; regenerate anytime with **New recovery codes**).

Two-factor applies only to password sign-ins—not Subsonic app passwords, passkeys, SSO, or already open sessions (use **Sign out everywhere else** to require re-authentication).

### Turning it off and admin resets

Turn it off under **Settings → Security → Turn off** with your password and a current or recovery code.

If a user loses both their authenticator and recovery codes, an admin can disable it under **Admin → Users → Manage → Sign-ins and security… → Turn off**. Admins cannot reset their own from there; another admin can, or a sole admin can still sign in with a registered passkey or connected SSO.

## Passkeys

Passkeys sign in using Face ID, Touch ID, Windows Hello, a PIN, or a security key, skipping both password and authenticator code.

> **Hostname warning:** Passkeys are bound to `PUBLIC_URL`'s hostname. Changing that hostname invalidates every existing passkey—users must sign in another way and register new ones.

Passkeys require [`PUBLIC_URL`](./configuration.md) to be an `https://` address (or `http://localhost:<port>` locally), and users must open the web app at that exact address.

### Adding and using a passkey

1. Open **Settings → Security → Add passkey**.
2. Name it, confirm with your password (or a sign-in from the last 10 minutes if passwordless), and complete the browser prompt.

Each account can hold up to 20 passkeys, managed in **Settings → Security**. Changing your own password keeps passkeys; review the list if you suspect unauthorized access.

### iOS associated domains

Standard iOS builds do not include a server-specific Associated Domains entry. For passkeys on iOS, enable Associated Domains for your app ID, add `webcredentials:music.example.com` (host only) to `ios.associatedDomains` in `apps/mobile/app.json`, and serve `https://music.example.com/.well-known/apple-app-site-association` as JSON (`{"webcredentials":{"apps":["TEAMID.com.example.squirmy"]}}`) over HTTPS on port 443. On Android, manage passkeys in **Account → Settings → Passkeys** and add them via the browser.

## Single sign-on (OpenID Connect)

Squirmy supports OpenID Connect providers including Authelia, Authentik, Keycloak, Kanidm, Pocket ID, and Google.

### Setting it up

1. Set [`PUBLIC_URL`](./configuration.md) to the address users visit. The callback URL is:
   ```text
   <PUBLIC_URL>/api/v1/auth/sso/callback
   ```
2. Create a **confidential** OpenID Connect (authorization code) client at your provider with that redirect URI, scopes `openid profile email` (plus `groups` if needed), and `client_secret_basic` (`client_secret_post` also works).
3. In **Admin → Server settings → Single sign-on**, enter the **Issuer URL** (e.g., `https://auth.example.com`, `https://auth.example.com/application/o/squirmy/`, `https://keycloak.example.com/realms/home`, or `https://accounts.google.com`), **Client ID**, and **Client secret**. Use HTTPS whenever traffic leaves the local machine.
4. Click **Test**, then turn on **Offer single sign-on**.

### Account matching and groups

Squirmy matches SSO sign-ins in order:

1. An already connected provider identity.
2. An existing account with a matching **verified email address** (set by an admin in **Admin → Users**), which is then linked.
3. Otherwise, a new account following **Admin → Server settings → Accounts → New accounts** (**Need approval**, **Open**, or **Off**). Usernames use **Username claim** (`preferred_username`); conflicts do not create duplicate accounts (assign the user's email to their existing account instead). Accounts created via SSO have no password until an admin sets one via **Reset password…**.

**Allowed groups** restricts every sign-in using **Groups claim** (`groups`, or a dotted path such as `realm_access.roles`). SSO skips Squirmy's 2FA.

Users link or unlink SSO in **Settings → Security** (passwordless accounts cannot disconnect their only sign-in method). Mobile apps authenticate through the system browser and return via `squirmy://auth/sso`; Apple TV signs in via [device pairing](#device-pairing).

### Disabling password sign-in and lockout recovery

> Confirm your admin account is connected to SSO—and keep a password on at least one admin account for emergency recovery—before turning off password sign-in.

**Turn off password sign-in** limits sign-in to SSO and passkeys and disables password sign-up (Subsonic app passwords keep working).

If your OIDC provider fails and no admin can sign in, set `SQUIRMY_ADMIN_PASSWORD_LOGIN=true` and restart the server. Admins with passwords can sign in and turn the setting off; remove the variable afterward. Check server logs for `Single sign-on failed` when diagnosing provider errors.
