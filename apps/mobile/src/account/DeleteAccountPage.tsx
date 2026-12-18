import { Button, ContentUnavailableView, HStack, ProgressView, SecureField, Section, Spacer, Text, TextField, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, autocorrectionDisabled, disabled, foregroundStyle, listRowBackground, onSubmit, submitLabel, textContentType,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { Linking } from 'react-native';
import { SheetPage } from '../SheetStack';
import { useColors } from '../theme';
import { useAccount } from './AccountProvider';
import { useAccountDeletion } from './accountDeletion';

/**
 * Why the account can't go, as a content-unavailable state's one line and symbol. The only
 * admin is offered the web's Users page, where another admin is made.
 */
const blocked = {
  disabled: { icon: 'person.crop.circle.badge.xmark', line: 'This server’s admin has turned this off. Ask them to delete your account.' },
  last_admin: { icon: 'person.badge.key', line: 'You’re this server’s only admin. Make someone else an admin first.' },
} as const;

/**
 * Delete Account on iOS, a page in the sheet that shows Settings. When the server won't delete
 * the account (its only admin, or turned off), that is all the page says, as a content-unavailable
 * state (the only admin gets a way to the web's Users page).
 * Otherwise what goes, the confirmation the server asks for, and one red button, which asks
 * once more in a system alert (`useAccountDeletion`).
 */
export function DeleteAccountPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const deletion = useAccountDeletion();
  const { state } = useAccount();
  const adminUsers = state.status === 'signedIn' ? `${state.server.url.replace(/\/+$/, '')}/admin/users` : null;
  if (!deletion) return <SheetPage title="Delete Account" onClose={onClose} />;
  const { user, info, message, error, ready, submit, busy, retry, fields } = deletion;
  const muted = foregroundStyle(colors.muted);
  const footer = (text: string, tone?: 'error') => <Text modifiers={[foregroundStyle(tone ? colors.danger : colors.muted)]}>{text}</Text>;
  return <SheetPage title="Delete Account" onClose={onClose}>
    {!info
      ? error
        ? <Section footer={footer(error, 'error')}><Button label="Try Again" onPress={retry} /></Section>
        : <Section modifiers={[listRowBackground('clear')]}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>
      : info.blocked
        // Nothing to fill in: the page is the system's content-unavailable state, as Apple's are.
        ? <Section modifiers={[listRowBackground('clear')]}>
          <ContentUnavailableView title="Can’t Delete This Account" systemImage={blocked[info.blocked].icon} description={blocked[info.blocked].line}
            actions={info.blocked === 'last_admin' && adminUsers
              ? <Button label="Open Admin on the Web" onPress={() => void Linking.openURL(adminUsers)} /> : undefined} />
        </Section>
        : <>
          <Section footer={footer(error ?? (info.confirm === 'password' ? 'Enter your password to confirm.' : `Type your username, ${user.username}, to confirm.`),
            error ? 'error' : undefined)}>
            {info.confirm === 'password'
              ? <Field secure placeholder="Password" value={fields.password} onChange={fields.setPassword} onSubmit={submit} />
              : <Field placeholder="Username" value={fields.username} onChange={fields.setUsername} onSubmit={submit} />}
            {info.twoFactor && <Field placeholder="Authentication Code" value={fields.code} onChange={fields.setCode} onSubmit={submit} code />}
          </Section>
          <Section footer={<Text modifiers={[muted]}>{message}</Text>}>
            <Button role="destructive" onPress={submit} modifiers={[disabled(!ready || busy), accessibilityLabel(busy ? 'Deleting' : 'Delete Account')]}>
              <HStack spacing={8}>
                <Text modifiers={[foregroundStyle(!ready && !busy ? colors.muted : colors.danger)]}>{busy ? 'Deleting…' : 'Delete Account'}</Text>
                {busy && <ProgressView />}
              </HStack>
            </Button>
          </Section>
        </>}
  </SheetPage>;
}

function Field({ placeholder, value, onChange, onSubmit: submit, secure, code }: {
  placeholder: string; value: string; onChange: (value: string) => void; onSubmit: () => void; secure?: boolean; code?: boolean;
}) {
  const text = useNativeState(value);
  const modifiers = [
    accessibilityLabel(placeholder), autocorrectionDisabled(), textInputAutocapitalization('never'), submitLabel('done'), onSubmit(submit),
    textContentType(secure ? 'password' : code ? 'oneTimeCode' : 'username'),
  ];
  return secure
    ? <SecureField text={text} onTextChange={onChange} placeholder={placeholder} modifiers={modifiers} />
    : <TextField text={text} onTextChange={onChange} placeholder={placeholder} modifiers={modifiers} />;
}
