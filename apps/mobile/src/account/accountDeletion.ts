import { ApiError } from '@squirmy/client-core';
import type { DeleteAccountRequest } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useMutation, useQuery } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { showAlert } from '../dialog';
import { useDownloadManager } from '../downloads/DownloadsProvider';
import { useStreamingCache } from '../streamingCache/context';
import { deviceNoun } from '../thisDevice';
import { useAccount } from './AccountProvider';
import { accountKey } from './accounts';
import { hasSession, signInErrorMessage } from './auth';

const device = deviceNoun();

/** Why the server would not delete the account now, by `AccountDeletion.blocked`. */
export const blockedNotes = {
  disabled: 'This server’s admin has turned this off. Ask them to delete your account.',
  last_admin: 'You’re the only admin of this server. Make someone else an admin first, in Admin → Users on the web.',
} as const;

/** What a refused deletion means, said under the fields. */
function deletionError(error: unknown, serverName: string): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'invalid_credentials': return 'That password isn’t right.';
      case 'username_mismatch': return 'That isn’t your username. Type it as it’s shown.';
      case 'invalid_code': return 'That code isn’t right. Enter the newest code from your authenticator app, or a recovery code.';
      case 'account_deletion_disabled': return blockedNotes.disabled;
      case 'last_admin': return blockedNotes.last_admin;
    }
  }
  return signInErrorMessage(error, serverName);
}

/**
 * Deleting the account in use, for Delete Account on both platforms: what the server needs to
 * delete it (`info`: the password or the username, a code with two-factor on, or why it won't),
 * the fields, and `submit`, which asks once more in an alert, since nothing brings the account back.
 * Null without a session.
 */
export function useAccountDeletion() {
  const { state, api, deleteAccount } = useAccount();
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const session = hasSession(state) ? state : null;
  const deletion = useQuery({
    queryKey: [...queryKeys.me(), 'deletion', session?.server.url],
    queryFn: () => api!.auth.deletion(),
    enabled: Boolean(session && api),
    gcTime: 0,
  });
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const remove = useMutation({
    mutationFn: (request: DeleteAccountRequest) => deleteAccount(request, () => {
      // What this device kept of the account goes with it.
      downloads?.removeAll();
      if (session) cache?.forgetAccount(accountKey(session.server.url, session.user.id));
    }),
    onError: () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
  });
  if (!session) return null;
  const { server, user } = session;
  const info = deletion.data;
  const ready = Boolean(info && (info.confirm === 'password' ? password : username.trim()) && (!info.twoFactor || code.trim()));
  const submit = () => {
    if (!info || !ready || remove.isPending) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    showAlert(`Delete your account on ${server.name}?`, 'This can’t be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete Account', style: 'destructive', onPress: () => remove.mutate({
          ...(info.confirm === 'password' ? { currentPassword: password } : { username: username.trim() }),
          ...(info.twoFactor && { code: code.trim() }),
        }),
      },
    ]);
  };
  const message = `Your likes, playlists, listening history and settings on ${server.name} are deleted, and you’re signed out everywhere. `
    + `Music you uploaded stays on the server. Downloads on this ${device} are removed. This can’t be undone.`;
  const error = remove.error ? deletionError(remove.error, server.name)
    : deletion.error ? `Couldn’t check what deleting your account needs. ${signInErrorMessage(deletion.error, server.name)}` : null;
  return {
    server, user, info, message, error, ready, submit, busy: remove.isPending, retry: () => void deletion.refetch(),
    fields: { password, setPassword, username, setUsername, code, setCode },
  };
}
