import { Button, HStack, ProgressView, Section, SecureField, Spacer, Text, TextField, VStack, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, autocorrectionDisabled, buttonStyle, disabled, font, foregroundStyle, listRowBackground, listRowInsets,
  textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { ApiError } from '@squirmy/client-core';
import { PasskeyName, type Passkey } from '@squirmy/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert } from 'react-native';
import { createPasskey, PasskeyError, supportsPasskeys } from '../../modules/passkeys';
import { useColors } from '../theme';
import { useAccount, useSignedInApi } from './AccountProvider';
import { deviceNoun } from '../thisDevice';

type Edit = { kind: 'add' } | { kind: 'rename'; passkey: Passkey };
type Action = { kind: 'add'; name: string; password: string } | { kind: 'rename'; id: string; name: string } | { kind: 'remove'; id: string };

export function PasskeysSection() {
  const { state } = useAccount();
  const api = useSignedInApi();
  const colors = useColors();
  const queryClient = useQueryClient();
  const [edit, setEdit] = useState<Edit | null>(null);
  const server = state.status === 'signedIn' ? state.server : null;
  const available = Boolean(server?.passkeysAvailable && supportsPasskeys());
  const queryKey = ['me', 'auth', 'security'];
  const security = useQuery({ queryKey, queryFn: () => api!.auth.security(), enabled: available });
  const change = useMutation({
    mutationFn: async (action: Action) => {
      if (action.kind === 'remove') return api!.auth.deletePasskey(action.id);
      if (action.kind === 'rename') return api!.auth.renamePasskey(action.id, { name: action.name });
      const { challenge, options } = await api!.auth.startPasskey({ currentPassword: action.password || undefined });
      const credential = await createPasskey(server!.url, options);
      if (!credential) return null;
      return api!.auth.addPasskey({ challenge, name: action.name, response: credential });
    },
    onSuccess: async result => {
      if (!result) return;
      await queryClient.invalidateQueries({ queryKey });
      setEdit(null);
    },
  });
  if (!available) return null;

  const begin = (action: Edit | null) => {
    change.reset();
    setEdit(action);
  };
  const remove = (passkey: Passkey) => {
    change.reset();
    Alert.alert('Remove Passkey?', `“${passkey.name}” will no longer sign in to this account.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => change.mutate({ kind: 'remove', id: passkey.id }) },
    ]);
  };
  const failure = change.error instanceof ApiError || change.error instanceof PasskeyError
    ? change.error.message : 'Couldn’t save the passkey change. Try again.';

  const failed = security.isError || (security.isPending && security.fetchStatus === 'paused');

  if (failed) {
    return <Section>
      <HStack>
        <VStack alignment="leading" spacing={2}>
          <Text>Couldn’t load passkeys</Text>
          <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted)]}>Check your connection to the server.</Text>
        </VStack>
        <Spacer />
        <Button label="Try Again" onPress={() => void security.refetch()} />
      </HStack>
    </Section>;
  }
  if (security.isPending) {
    return <Section modifiers={[listRowBackground('clear'), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })]}>
      <HStack><Spacer /><ProgressView /><Spacer /></HStack>
    </Section>;
  }

  return <Section footer={<Text modifiers={[foregroundStyle(colors.muted)]}>Passkeys let you sign in with Face ID or Touch ID without typing your password.</Text>}>
    {security.data?.passkeys.map(passkey => <VStack key={passkey.id} alignment="leading" spacing={6}>
      <Text modifiers={[font({ textStyle: 'body', weight: 'medium' })]}>{passkey.name}</Text>
      <HStack spacing={16}>
        <Button label="Rename" onPress={() => begin({ kind: 'rename', passkey })}
          modifiers={[buttonStyle('borderless'), accessibilityLabel(`Rename ${passkey.name}`), tint(colors.accent), disabled(change.isPending || !!edit)]} />
        <Button label="Remove" role="destructive" onPress={() => remove(passkey)}
          modifiers={[buttonStyle('borderless'), accessibilityLabel(`Remove ${passkey.name}`), disabled(change.isPending || !!edit)]} />
      </HStack>
    </VStack>)}
    {security.data && !edit && <Button label="Add Passkey" systemImage="plus" onPress={() => begin({ kind: 'add' })}
      modifiers={[tint(colors.accent), disabled(change.isPending)]} />}
    {edit && <PasskeyForm key={edit.kind === 'rename' ? edit.passkey.id : 'add'} edit={edit} busy={change.isPending}
      needsPassword={Boolean(security.data?.hasPassword)} onSave={change.mutate} onCancel={() => begin(null)} />}
    {change.isError && <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.danger)]}>{failure}</Text>}
  </Section>;
}

function PasskeyForm({ edit, busy, needsPassword, onSave, onCancel }: {
  edit: Edit; busy: boolean; needsPassword: boolean; onSave: (action: Action) => void; onCancel: () => void;
}) {
  const colors = useColors();
  const initial = edit.kind === 'add' ? deviceNoun() : edit.passkey.name;
  const [name, setName] = useState(initial);
  const [password, setPassword] = useState('');
  const nameField = useNativeState(initial);
  const passwordField = useNativeState('');
  const askPassword = edit.kind === 'add' && needsPassword;
  const valid = PasskeyName.safeParse(name);
  return <>
    <TextField text={nameField} onTextChange={setName} placeholder="Passkey Name"
      modifiers={[accessibilityLabel('Passkey name'), disabled(busy)]} />
    {askPassword && <SecureField text={passwordField} onTextChange={setPassword} placeholder="Current Password"
      modifiers={[accessibilityLabel('Current password'), autocorrectionDisabled(), textInputAutocapitalization('never'), disabled(busy)]} />}
    <HStack spacing={16}>
      <Button label={edit.kind === 'add' ? 'Continue' : 'Save Name'}
        modifiers={[buttonStyle('borderless'), tint(colors.accent), disabled(busy || !valid.success || (askPassword && !password))]}
        onPress={() => {
          if (!valid.success) return;
          if (edit.kind === 'add') onSave({ kind: 'add', name: valid.data, password });
          else onSave({ kind: 'rename', id: edit.passkey.id, name: valid.data });
        }} />
      <Button label="Cancel" onPress={onCancel} modifiers={[buttonStyle('borderless'), disabled(busy)]} />
      {busy && <ProgressView />}
    </HStack>
  </>;
}
