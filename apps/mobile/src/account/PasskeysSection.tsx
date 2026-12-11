import { ApiError } from '@squirmy/client-core';
import { PasskeyName, type Passkey } from '@squirmy/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { loadFailure } from '../data/errors';
import { showAlert } from '../dialog';
import { Button, ButtonGroup, IconButton, ListItem, TextField, list, useM3Colors } from '../material';
import { useAccount, useSignedInApi } from './AccountProvider';
import { ActionItem, SectionLoading, SettingsSection } from './SettingsList';

type Action = { kind: 'rename'; id: string; name: string } | { kind: 'remove'; id: string };

const footer = 'Passkeys sign in to Squirmy on the web, iPhone and iPad. This app signs in with your password or single sign-on.';

/**
 * The account's passkeys on Android: listed, renamed and removed here, added in the browser.
 * The app cannot make or use one: it has no Credential Manager module, and a passkey for a
 * self-hosted server would need that server to publish Digital Asset Links for the app's
 * signing key and accept its `android:apk-key-hash` origin.
 */
export function PasskeysSection() {
  const { state } = useAccount();
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState<string | null>(null);
  const server = state.status === 'signedIn' ? state.server : null;
  const available = Boolean(server?.passkeysAvailable);
  const queryKey = ['me', 'auth', 'security'];
  const security = useQuery({ queryKey, queryFn: () => api!.auth.security(), enabled: available });
  const change = useMutation({
    mutationFn: async (action: Action) => {
      if (action.kind === 'remove') await api!.auth.deletePasskey(action.id);
      else await api!.auth.renamePasskey(action.id, { name: action.name });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      setRenaming(null);
    },
  });
  if (!available || !server) return null;

  const rename = (id: string | null) => {
    change.reset();
    setRenaming(id);
  };
  const remove = (passkey: Passkey) => {
    change.reset();
    showAlert('Remove passkey?', `“${passkey.name}” will no longer sign in to this account.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => change.mutate({ kind: 'remove', id: passkey.id }) },
    ]);
  };
  // Security settings on the web app, which is served from the server's own address.
  const addInBrowser = () => void WebBrowser.openBrowserAsync(`${server.url.replace(/\/+$/, '')}/settings/security`);
  const failure = change.isError
    ? change.error instanceof ApiError ? change.error.message : 'Couldn’t save the passkey change. Try again.'
    : null;

  const failed = security.isError || (security.isPending && security.fetchStatus === 'paused');

  if (failed) {
    return <SettingsSection title="Passkeys" error={`Couldn’t load passkeys. ${loadFailure(security.error).description}`}>
      <ActionItem headline="Try again" icon="arrow.clockwise" onPress={() => void security.refetch()} />
    </SettingsSection>;
  }
  if (!security.data) {
    return <View>
      <SettingsSection title="Passkeys" />
      <SectionLoading label="Loading passkeys" />
    </View>;
  }
  return <SettingsSection title="Passkeys" error={failure} footer={footer}>
    {security.data.passkeys.map(passkey => passkey.id === renaming
      ? <RenameRow key={passkey.id} passkey={passkey} busy={change.isPending}
        onSave={name => change.mutate({ kind: 'rename', id: passkey.id, name })} onCancel={() => rename(null)} />
      : <ListItem key={passkey.id} headline={passkey.name} leading={{ icon: 'person.badge.key' }}
        trailing={<View style={styles.actions}>
          <IconButton icon="pencil" accessibilityLabel={`Rename ${passkey.name}`} disabled={change.isPending || Boolean(renaming)}
            onPress={() => rename(passkey.id)} />
          <IconButton icon="trash" accessibilityLabel={`Remove ${passkey.name}`} disabled={change.isPending || Boolean(renaming)}
            onPress={() => remove(passkey)} />
        </View>} />)}
    <ActionItem headline="Add a passkey in your browser" icon="arrow.up.forward.square" onPress={addInBrowser} />
  </SettingsSection>;
}

/** The passkey's row while it is renamed: its name in a field, Cancel and Save under it. `segment` is set by the group. */
function RenameRow({ passkey, busy, onSave, onCancel, segment }: {
  passkey: Passkey; busy: boolean; onSave: (name: string) => void; onCancel: () => void;
  segment?: { first: boolean; last: boolean };
}) {
  const colors = useM3Colors();
  const [name, setName] = useState(passkey.name);
  const valid = PasskeyName.safeParse(name);
  const tooLong = name.trim().length > 60;
  const save = () => { if (valid.success && !busy) onSave(valid.data); };
  const outer = list.segmentOuter;
  const inner = list.segmentInner;
  return <View style={[styles.rename, {
    backgroundColor: colors.surfaceContainer,
    borderTopLeftRadius: segment?.first ? outer : inner, borderTopRightRadius: segment?.first ? outer : inner,
    borderBottomLeftRadius: segment?.last ? outer : inner, borderBottomRightRadius: segment?.last ? outer : inner,
  }]}>
    <TextField label="Passkey name" value={name} onChangeText={setName} autoFocus disabled={busy} returnKeyType="done"
      onSubmitEditing={save} error={tooLong} supportingText={tooLong ? 'Use 60 characters or fewer.' : null} />
    <ButtonGroup style={styles.buttons}>
      <Button label="Cancel" variant="text" disabled={busy} onPress={onCancel} />
      <Button label={busy ? 'Saving…' : 'Save'} variant="tonal" disabled={busy || !valid.success} onPress={save} />
    </ButtonGroup>
  </View>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', alignItems: 'center' },
  rename: { padding: list.padding, gap: 12 },
  buttons: { justifyContent: 'flex-end' },
});
