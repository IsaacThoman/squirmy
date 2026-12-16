# Signing in and security

How people sign in to a Squirmy server, and what an admin can do when something goes wrong. For accounts, roles and approving new ones, see [Users and access](./users.md).

| Way to sign in | Web app | iOS and Android apps | Apple TV app | Subsonic apps |
|---|---|---|---|---|
| Username and password | yes | yes | yes | no |
| Password and an authenticator code ([two-factor](#two-factor-authentication)) | yes | yes | yes | no |
| [Passkey](#passkeys) | yes | [Associated iOS builds](#ios-associated-domains) only | no | no |
| [Single sign-on](#single-sign-on-openid-connect) (OpenID Connect) | yes | yes | no | no |
| [TV pairing](#apple-tv-pairing) | approve | approve | sign in | no |
| [Speaker pairing](./speaker.md#pairing) | approve | approve | no | no |
| [Apple Watch pairing](../use/watch.md#signing-in) | approve | approve | no | no |
| [App password](./users.md#app-passwords) | no | no | no | yes |

## Sessions

Each sign-in opens a session: a random token that the server keeps only as a hash. The web app holds it in an httpOnly cookie, the apps in the system keychain. A session lasts 180 days and renews while it is used.

**Settings → Security → Where you're signed in** lists your sessions, most recently used first: the browser or device, when it last did something, and when and how it signed in. **Sign out** ends one session, and **Sign out everywhere else** ends all but the one you are using. The ended browser or app is signed out at once, and has to sign in again. App passwords are separate credentials and keep working; revoke them under **Settings → App passwords**.

The list shows no locations: Squirmy does not look addresses up with outside services.

An admin can do the same for anyone, from **Admin → Users → Manage → Sign-ins and security…**: sign out one session, or **Sign out everywhere**. Changing your password, an admin resetting it and disabling an account still end sessions as described in [Managing accounts](./users.md#managing-accounts).

## Apple TV pairing

Connect the TV to a server. It shows a QR code and an eight-character code that expire in ten minutes. The QR uses `PUBLIC_URL` when configured, or the server address the TV used. Squirmy draws the QR locally. Approve from an existing Squirmy session in your browser or in the iOS or Android app under **Account → Sign in a device**. Password, authenticator, passkey, and single sign-on sessions can approve a TV. API tokens and Subsonic app passwords cannot approve one.

Only approve a request you started. Check the code against the TV screen and review the TV name, IP address seen by the server, and the account to be signed in. Approval and redemption each work once. Ending the approving session before the TV redeems the code cancels the approval. The TV appears in **Settings → Security → Where you're signed in**, where you can sign it out independently.

A [Squirmy speaker](./speaker.md) pairs the same way. It shows its code in its log and on its status page, and the web app also takes it in **Settings → Security → Add a speaker**. The approval page says it is a speaker, and the speaker is listed as a Squirmy speaker, signed in by pairing.

The [Apple Watch app](../use/watch.md) pairs the same way too. Its iPhone approves the code by itself when Squirmy is signed in there; otherwise the watch shows the code and a QR code for **Account → Sign in a Device…** on an iPhone or Android phone, or the `/pair` page in a browser.

### LAN discovery

Set `SQUIRMY_LAN_DISCOVERY=true` and restart the API server to advertise its direct HTTP port as `_squirmy._tcp` over Bonjour, which the Apple TV app and the Apple Watch app's manual sign-in list. The default is off. Enable it only when the direct port is reachable on a trusted LAN. It is independent of `PUBLIC_URL`, so the TV can connect over the LAN while the phone opens the QR at your HTTPS address. For an HTTPS connection on the TV, enter the HTTPS address manually.

The TV and server need to be on a network that passes multicast DNS. A bridged Docker network usually keeps these announcements inside the container. Use a directly reachable host network where supported or enter the server address manually.

## Two-factor authentication

With two-factor authentication on, signing in with a password also asks for a six-digit code from an authenticator app (1Password, Google Authenticator, Authy, Bitwarden and others; any app that supports TOTP, [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238), with the usual 30-second codes).

### Turning it on

1. Open **Settings → Security** and choose **Turn on** next to **Authenticator app**.
2. Enter your password.
3. Scan the QR code with the app, or type the setup key into it. The server draws the QR code itself; the secret is not sent anywhere else.
4. Enter the code the app shows, and choose **Turn on**.
5. Save the ten **recovery codes**. Each one signs you in once in place of a code, if you lose your phone. They are shown only this once; **New recovery codes** (with your password and a current code) replaces the whole set.

From then on, the web, iOS, Android and Apple TV apps ask for a code after the password. A code works once, and a code from just before or after the current one is accepted, for a phone clock that is a little off.

### Turning it off

**Settings → Security → Turn off** takes your password and a current code (or an unused recovery code), so neither someone who borrowed a signed-in browser nor someone who only knows your password can turn it off.

If you lost both your phone and your recovery codes, ask an admin: **Admin → Users → Manage → Sign-ins and security… → Turn off** removes the second factor from that account. Admins cannot do this for their own account from there; another admin can. A sole admin with a registered passkey or connected single sign-on account can still sign in that way. If password sign-in is the only option and all recovery codes are lost, an operator can remove the admin’s row from the `totp_credentials` table to restore access.

### What it covers

The code is asked for when someone signs in with a password. It does not apply to:

- **App passwords** for Subsonic apps. They are random passwords for one app each, created in Settings after confirming your password or, for a passwordless account, signing in within the last ten minutes; Subsonic's sign-in has no room for a second step. Revoke one under **Settings → App passwords** if a device is lost.
- **Sessions already open** when you turn it on. Use **Sign out everywhere else** if you want every device to sign in again with a code.

### Limits

For API clients, `POST /api/v1/auth/login` returns `two_factor_required` with `error.details.challenge` when a second factor is needed. Send that challenge and the authenticator or recovery code as `{"challenge":"…","code":"…"}` to `POST /api/v1/auth/login/two-factor` to receive the session token.

After a right password, the server waits 5 minutes for the code, and 5 wrong codes end that attempt: the password has to be entered again. Wrong codes are also counted per account, wherever they come from: after 10 in an hour, the account waits out the rest of the hour before another code is checked. Someone trying codes already has the password, so change it if this happens and you did not do it. Secrets are stored encrypted with the server secret, and recovery codes only as keyed hashes. The per-account rate limit is held in memory. Each challenge and its attempt count are stored in the database.

## Passkeys

A passkey signs in with the device's own lock (Face ID, Touch ID, Windows Hello, a PIN or a security key) instead of a password. Passkeys are kept by the device or a password manager (iCloud Keychain, Google Password Manager, 1Password, Bitwarden…), which can sync them to your other devices. The server keeps only the public half.

### What the server needs

Browsers offer passkeys only on a secure page, and a passkey belongs to one host name. So passkeys work when **[`PUBLIC_URL`](./configuration.md) is an `https://` address**, such as `https://music.example.com`, and people open the web app at that address. (For development, `http://localhost:<port>` works too.) Without it, **Settings → Security** says so and the sign-in page offers no passkey button. Opening the web app at another address (a LAN IP, a second host name) shows the passkey button but the browser offers no passkey there.

The relying party ID is `PUBLIC_URL`'s host name. **Changing the host name** makes every passkey unusable: people sign in with their password and add new ones. Moving the server behind the same name changes nothing.

### Adding and using one

1. Open **Settings → Security** and choose **Add passkey**.
2. Name the passkey and confirm with your account password. If your account has no password, sign in again if your session is more than ten minutes old. The name defaults to the browser’s.
3. Follow the browser's prompt.

On the sign-in page, **Sign in with a passkey** lets the browser offer the passkeys it has for the server; no username is needed. A passkey sign-in skips the authenticator code: the device already checked who you are (user verification is required). **Rename** and **Remove** are next to each passkey; an account can hold 20.

An admin resetting someone's password or disabling their account removes their passkeys, as it does their app passwords. Changing your own password keeps them: check the list in **Settings → Security** if you think someone else had your account. Admins see someone's passkeys in **Manage → Sign-ins and security…**.

### iOS associated domains

On iOS 16 or later, a build linked to your server’s domain can register and use passkeys. Connect to the public HTTPS address in `PUBLIC_URL` on port 443.

1. Enable Associated Domains for your app identifier in the Apple Developer portal and sign the app with a provisioning profile that includes that capability.
2. In the Expo iOS configuration in `apps/mobile/app.json`, set `ios.associatedDomains` to include `webcredentials:music.example.com`. Use your server's host without a scheme, port, or path. Generate and sign the iOS project.
3. Serve `https://music.example.com/.well-known/apple-app-site-association` as JSON over HTTPS. Use the application identifier from your signed build, for example `{"webcredentials":{"apps":["TEAMID.com.example.squirmy"]}}`. Configure your reverse proxy to serve this file. [Apple’s Associated Domains guide](https://developer.apple.com/documentation/xcode/supporting-associated-domains) covers delivery and debugging. If this domain also supports a [Listen Together App Clip](./playback.md#ios-app-clip), keep the entries for both features in that file.

Standard builds ship without a server-specific Associated Domains entry. On your associated build, go to **Account → Settings → Passkeys** to add, rename, or remove a passkey. **Sign in with Passkey** asks iOS for a passkey for that server. Apple TV and Android use their existing sign-in methods; on Android, **Account → Settings → Passkeys** lists your passkeys to rename or remove, and **Add a passkey in your browser** opens the web app's security settings.

### Limits

Passkey sign-ins are limited to 20 a minute per address. Each ceremony has its own challenge, which lasts 5 minutes and is used once. A passkey whose signature counter goes backwards (a sign of a copied authenticator) is refused.

## Single sign-on (OpenID Connect)

Squirmy can sign people in through an OpenID Connect provider you run or use: Authelia, Authentik, Keycloak, Kanidm, Pocket ID, Google and others. The sign-in page then shows **Sign in with …**, people can connect their existing accounts, and you can turn password sign-in off.

It uses the authorization code flow with PKCE, state and nonce, and the provider's discovery document (`/.well-known/openid-configuration`). The ID token's signature, issuer, audience, expiry and nonce are checked; userinfo, when the provider has it, adds claims the ID token leaves out. A browser cookie ties each round trip to the browser that started it, so a callback link sent to someone else signs nobody in.

### Setting it up

1. Set [`PUBLIC_URL`](./configuration.md) to the address people use. The provider sends them back to `<PUBLIC_URL>/api/v1/auth/sso/callback`.
2. At the provider, create a **confidential** client (OpenID Connect, authorization code) with that callback as its redirect URI, the scopes `openid profile email` (plus `groups` where the provider needs it to send groups), and client authentication `client_secret_basic` (`client_secret_post` also works when the provider offers only that).
3. In **Admin → Server settings → Single sign-on**, enter the **Issuer URL** (the provider's address for this client, such as `https://auth.example.com` for Authelia, `https://auth.example.com/application/o/squirmy/` for Authentik, `https://keycloak.example.com/realms/home` for Keycloak, `https://accounts.google.com` for Google), the **Client ID** and the **Client secret**. The screen shows the callback address to copy.
4. Choose **Test**: it loads the provider's configuration with what you saved.
5. Turn on **Offer single sign-on**.

An issuer on plain `http://` is accepted (a provider on the same private network), but use https wherever the traffic leaves the machine.

### Who gets in, and as whom

When someone signs in with the provider, Squirmy looks for:

1. An account already **connected** to that provider account (by its issuer and subject).
2. An account with the same **email address**, when the provider says it verified that address. Only admins set emails: **Admin → Users → Add user** or **Manage → Edit…**. That account is then connected.
3. Otherwise, a new account, as **Admin → Server settings → Accounts → New accounts** says: waiting for your approval under **Need approval** (the default), a member at once under **Open**, and none under **Off**. Its username comes from the **Username claim** (`preferred_username`; an email gives the part before the @, and characters a username cannot have become dashes). If that username is taken, sign-in says so instead of making a second account: give the existing account the person's email address. Accounts made this way have no password; their owners sign in with the provider or a passkey, and an admin can set a password with **Reset password…**.

With **New accounts** off, people need an account first (made by an admin with their email, or connected by them from their settings). An account waiting for approval signs in with the provider to its waiting screen, as one made by signing up does; see [Approving people](./users.md#approving-people). (This replaces the earlier **Create accounts** switch: one setting now decides how anyone joins.)

**Allowed groups** limits sign-in to members of the listed groups, read from the **Groups claim** (`groups`; a dotted path such as `realm_access.roles` reaches into nested claims). It applies to every sign-in, not only new accounts.

Signing in with the provider skips Squirmy's two-factor step: the provider decides how people prove who they are.

### Connecting an existing account

In **Settings → Security**, **Connect** (with your password) sends you to the provider and back; you can then sign in either way. **Disconnect** removes the link; an account without a password cannot remove its only way in. One provider account can be connected to one Squirmy account.

### The iOS and Android apps

The iOS and Android apps show **Sign In with …** and open the provider in a system browser, which returns to the app with a one-time code (valid for two minutes, used once) that the app trades for a session. The return address is `squirmy://auth/sso` (or `squirmy-dev://auth/sso` for a development build). To sign in on Apple TV with that account, use [TV pairing](#apple-tv-pairing) from a phone or browser signed in through the provider.

### Turning password sign-in off

**Turn off password sign-in** makes the sign-in page offer only single sign-on and passkeys, and turns signing up with a password off (it would make an account that could not sign in). App passwords for Subsonic apps keep working. To avoid locking everyone out, it can be turned on only while single sign-on is set up and on, and only by an admin whose own account is connected to the provider; single sign-on cannot be turned off while it is on.

If the provider breaks and no admin can sign in, set the environment variable `SQUIRMY_ADMIN_PASSWORD_LOGIN=true` and restart: admins (only) can sign in with their password again, and turn the setting off. Remove the variable afterwards. An admin who has no password (made by single sign-on) needs another admin to set one first; on a server with only such an admin, set a password hash in the database, or turn the setting off there (`server_settings`, key `settings`, `passwordLoginDisabled`).

### Errors

The sign-in page says why single sign-on sent someone back: cancelled at the provider, too slow or started in another browser, not in an allowed group, no account while new accounts are off, a username already taken, a disabled account, or an answer that could not be checked (a wrong client secret, a clock far off, a misconfigured provider). The server log has the details of the last kind (`Single sign-on failed`).
