import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { AccountPagesSheet } from './AccountPages';
import { blockedNotes, useAccountDeletion } from './accountDeletion';
import { DeleteAccountPage } from './DeleteAccountPage';
import { AuthField, AuthLink, AuthPage, AuthSection, AuthSubmit } from './AuthForm';

/** Delete Account opened as a sheet of its own; Settings pushes the same page inside its sheet. */
export function DeleteAccountSheet() {
  const router = useRouter();
  return <AccountPagesSheet><DeleteAccountPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

/**
 * Deletes the account in use from the waiting screen (`useAccountDeletion`), in place, not as a sheet: an approval arriving meanwhile replaces
 * the screen, where tearing down a sheet over it with a field still focused aborts SwiftUI's form.
 * Android draws its own (`DeleteAccountScreen.android.tsx`).
 */
export function DeleteAccountScreen({ onClose }: { onClose: () => void }) {
  const deletion = useAccountDeletion();
  if (!deletion) return null;
  const { user, info, message, error, ready, submit, busy, retry, fields } = deletion;
  const { password, setPassword, username, setUsername, code, setCode } = fields;

  // When the account can't be deleted, the reason is what the page says, ahead of anything else.
  return <AuthPage title="Delete Account" message={info?.blocked ? blockedNotes[info.blocked] : message} destructive>
    {info && !info.blocked && <>
      <AuthSection footer={error ?? (info.confirm === 'password' ? 'Enter your password to confirm.' : `Type your username, ${user.username}, to confirm.`)}
        tone={error ? 'error' : 'note'}>
        {info.confirm === 'password'
          ? <AuthField kind="password" placeholder="Password" value={password} onChange={setPassword} onSubmit={submit} autoFocus />
          : <AuthField kind="username" placeholder="Username" value={username} onChange={setUsername} onSubmit={submit} autoFocus />}
        {info.twoFactor && <AuthField kind="code" placeholder="Authentication code" value={code} onChange={setCode} onSubmit={submit} />}
      </AuthSection>
      <AuthSubmit title="Delete Account" busyTitle="Deleting…" busy={busy} disabled={!ready} destructive onPress={submit} />
    </>}
    {/* Why it couldn't be checked, under the way back. */}
    <AuthSection footer={info ? null : error} tone="error">
      {!info && error && <AuthLink title="Try Again" icon="arrow.clockwise" onPress={retry} />}
      <AuthLink title={info?.blocked ? 'Close' : 'Cancel'} onPress={onClose} />
    </AuthSection>
  </AuthPage>;
}
