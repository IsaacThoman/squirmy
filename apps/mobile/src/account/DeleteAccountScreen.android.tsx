import { useRouter } from 'expo-router';
import { useRef, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { closeSheet } from '../closeSheet';
import { displayFontScale } from '../fontScale';
import { Button, Dialog, IconButton, LoadingIndicator, Text, gutter, shape, useKeyboardInset, useM3Colors } from '../material';
import { Icon } from '../ui';
import { blockedNotes, useAccountDeletion } from './accountDeletion';
import { AuthField, AuthSection } from './AuthForm';

/** Settings → Delete account, a full-screen dialog over Settings. */
export function DeleteAccountSheet() {
  const router = useRouter();
  return <DeleteAccountScreen onClose={() => closeSheet(router)} />;
}

/**
 * Delete account on Android, as Material's full-screen dialog: a top app bar with close and the
 * title, what deleting takes in an error-container card, the field that confirms it, and the
 * one filled destructive action across the foot of the form (`useAccountDeletion` asks once
 * more in a dialog). While the server says it can't be deleted (the only admin, or turned off),
 * a dialog says why over the page, with Close as its one action. Also shown in place from the
 * waiting screen.
 */
export function DeleteAccountScreen({ onClose }: { onClose: () => void }) {
  const colors = useM3Colors();
  const { top, bottom } = useSafeAreaInsets();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboard = useKeyboardInset(scroll);
  const deletion = useAccountDeletion();
  if (!deletion) return null;
  const { user, info, message, error, ready, submit, busy, retry, fields } = deletion;
  const { password, setPassword, username, setUsername, code, setCode } = fields;
  const blocked = info?.blocked ? blockedNotes[info.blocked] : null;
  return <View style={[styles.page, { backgroundColor: colors.surface, paddingBottom: keyboard }]}>
    <View style={[styles.bar, { paddingTop: top, minHeight: top + 64 }]}>
      <IconButton icon="xmark" accessibilityLabel="Close" onPress={onClose} />
      <Text variant="titleLarge" accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={displayFontScale} style={styles.title}>Delete account</Text>
    </View>
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={[styles.content, { paddingBottom: bottom + 24 }]}>
      <View style={[styles.warning, { backgroundColor: colors.errorContainer }]}>
        <Icon name="exclamationmark.triangle" size={24} color={colors.onErrorContainer} />
        <Text variant="bodyLarge" color={colors.onErrorContainer} style={styles.flex}>{message}</Text>
      </View>
      {!info && !error && <View style={styles.loading}><LoadingIndicator accessibilityLabel="Checking what deleting your account needs" /></View>}
      {!info && error && <View style={styles.failed}>
        <Text variant="bodyMedium" color={colors.error} accessibilityLiveRegion="polite">{error}</Text>
        <Button variant="tonal" icon="arrow.clockwise" label="Try again" onPress={retry} style={styles.start} />
      </View>}
      {info && !info.blocked && <>
        <AuthSection footer={error ?? (info.confirm === 'password' ? 'Enter your password to confirm.' : `Type your username, ${user.username}, to confirm.`)}
          tone={error ? 'error' : 'note'}>
          {info.confirm === 'password'
            ? <AuthField kind="password" placeholder="Password" value={password} onChange={setPassword} onSubmit={submit} autoFocus />
            : <AuthField kind="username" placeholder="Username" value={username} onChange={setUsername} onSubmit={submit} autoFocus />}
          {info.twoFactor && <AuthField kind="code" placeholder="Authentication code" value={code} onChange={setCode} onSubmit={submit} />}
        </AuthSection>
        <Button label={busy ? 'Deleting…' : 'Delete account'} size="m" fill busy={busy} disabled={!ready} destructive onPress={submit} />
      </>}
    </ScrollView>
    <Dialog visible={Boolean(blocked)} icon="exclamationmark.triangle" title="Your account can’t be deleted yet" text={blocked ?? undefined}
      confirm={{ label: 'Close', onPress: onClose }} onDismiss={onClose} />
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 4, paddingRight: gutter },
  title: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: gutter, paddingTop: 8, gap: 24, width: '100%', maxWidth: 560, alignSelf: 'center' },
  warning: { flexDirection: 'row', alignItems: 'flex-start', gap: 16, padding: 16, borderRadius: shape.large },
  loading: { alignItems: 'center', paddingTop: 24 },
  failed: { gap: 12 },
  start: { alignSelf: 'flex-start' },
});
