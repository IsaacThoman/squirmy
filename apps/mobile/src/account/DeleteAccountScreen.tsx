import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { blockedNotes, useAccountDeletion } from './accountDeletion';
import { AuthField, AuthLink, AuthPage, AuthSection, AuthSubmit } from './AuthForm';

/** Settings → Delete Account, a sheet over Settings. */
export function DeleteAccountSheet() {
  const router = useRouter();
  return <DeleteAccountScreen onClose={() => closeSheet(router)} />;
}

/**
 * Deletes the account in use, from Settings and from the waiting screen (`useAccountDeletion`).
 * The waiting screen shows it in place, not as a sheet: an approval arriving meanwhile replaces
 * the screen, where tearing down a sheet over it with a field still focused aborts SwiftUI's form.
 * Android draws its own (`DeleteAccountScreen.android.tsx`).
 */
export function DeleteAccountScreen({ onClose }: { onClose: () => void }) {
  const deletion = useAccountDeletion();
  if (!deletion) return null;
  const { user, info, message, error, ready, submit, busy, retry, fields } = deletion;
  const { password, setPassword, username, setUsername, code, setCode } = fields;

  return <AuthPage title="Delete Account" message={message} destructive>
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
    {/* Why it can't be deleted now, or couldn't be checked, under the way back. */}
    <AuthSection footer={info?.blocked ? blockedNotes[info.blocked] : info ? null : error} tone="error">
      {!info && error && <AuthLink title="Try Again" icon="arrow.clockwise" onPress={retry} />}
      <AuthLink title={info?.blocked ? 'Close' : 'Cancel'} onPress={onClose} />
    </AuthSection>
  </AuthPage>;
}
