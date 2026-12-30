import { createContext, useContext, type ComponentRef, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View, type TextInputProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandMark } from '../BrandMark';
import { sentenceCase } from '../dialogButtons';
import { Button, DropdownMenu, MaterialShape, Text, TextField, useKeyboardInset, useM3Colors, type TextFieldHandle } from '../material';
import { Icon } from '../ui';
import { SystemBack } from '../systemBack';
import { protocolNames, type Server } from './server';
import { displayAddress, serverVersion } from './address';

export type ServerChoice = 'squirmy' | keyof typeof protocolNames;
export type ServerPickerProps = { value: ServerChoice; onChange: (kind: ServerChoice) => void };

export function ServerPicker({ value, onChange }: ServerPickerProps) {
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState(false);
  const names = { squirmy: 'Squirmy', ...protocolNames };
  return <View ref={anchor} collapsable={false}>
    <Button variant="tonal" icon="chevron.down" label={names[value]} accessibilityLabel={`Server type, ${names[value]}`} onPress={() => setOpen(true)} />
    <DropdownMenu anchor={anchor} visible={open} onDismiss={() => setOpen(false)} matchAnchorWidth
      entries={(Object.keys(names) as ServerChoice[]).map(kind => ({
        title: names[kind], selected: kind === value, onPress: () => onChange(kind),
      }))} />
  </View>;
}

export type FieldKind = 'url' | 'username' | 'password' | 'newPassword' | 'code';
/** `clear` empties the field without rebuilding it: iOS offers to save a password whose filled field disappears. */
export type FieldHandle = { focus: () => void; clear: () => void };

/** Every page before the app opens under the mascot. `destructive` (deleting the account) shows a warning instead, on Android. */
/** iOS puts Cancel in the navigation bar. Android takes system Back for the current step. */
export type AuthPageProps = { title: string; message: string; destructive?: boolean; onCancel?: () => void; onBack?: () => void; children: ReactNode };
export type AuthSectionProps = { title?: string; footer?: string | null; tone?: 'error' | 'note'; children: ReactNode };
export type AuthFieldProps = {
  kind: FieldKind;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  autoFocus?: boolean;
  ref?: Ref<FieldHandle>;
};
/** `busyTitle` replaces the title while `busy`, next to a spinner. `destructive` is red, for deleting an account. */
export type AuthSubmitProps = {
  title: string; variant?: 'primary' | 'secondary'; icon?: string; busyTitle?: string;
  busy?: boolean; disabled?: boolean; destructive?: boolean; onPress: () => void;
};
export type AuthLinkProps = { title: string; icon?: string; destructive?: boolean; onPress: () => void };
/** A paragraph in a section, such as the admin's message to people waiting for approval. */
export type AuthNoteProps = { text: string };
export type AuthServerProps = { server: Server; onChange: () => void };

const inputProps: Record<FieldKind, TextInputProps> = {
  url: { keyboardType: 'url', autoComplete: 'url', returnKeyType: 'go' },
  username: { autoComplete: 'username', returnKeyType: 'next' },
  password: { autoComplete: 'current-password', returnKeyType: 'go' },
  newPassword: { autoComplete: 'new-password', returnKeyType: 'go' },
  code: { autoComplete: 'one-time-code', returnKeyType: 'go' },
};

/** A section's error state, which its fields draw in `error` as its footer explains. */
const SectionTone = createContext(false);

/**
 * Material 3 Expressive onboarding: the mascot on a nine-sided cookie in `primaryContainer` (a
 * warning on `errorContainer` for deleting the account), an emphasized headline, then the section's fields, buttons and links. It scrolls clear of the
 * keyboard, which a drag puts away.
 */
export function AuthPage({ title, message, destructive, onBack, children }: AuthPageProps) {
  const colors = useM3Colors();
  const { top, bottom } = useSafeAreaInsets();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboard = useKeyboardInset(scroll);
  return <View style={[styles.page, { backgroundColor: colors.surface, paddingBottom: keyboard }]}>
    {onBack && <SystemBack enabled onBack={onBack} />}
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={[styles.content, { paddingTop: top + 40, paddingBottom: bottom + 24 }]}>
      <View style={styles.header}>
        <MaterialShape name="Cookie9Sided" size={136} color={destructive ? colors.errorContainer : colors.primaryContainer} style={styles.mark}>
          {destructive ? <Icon name="exclamationmark.triangle" size={56} color={colors.onErrorContainer} /> : <BrandMark size={84} />}
        </MaterialShape>
        <Text variant="headlineLargeEmphasized" color={colors.onSurface} accessibilityRole="header" style={styles.center}>{sentenceCase(title)}</Text>
        <Text variant="bodyLarge" color={colors.onSurfaceVariant} style={styles.center}>{message}</Text>
      </View>
      {children}
    </ScrollView>
  </View>;
}

/** Fields (or links) with the line under them, as a text field's supporting text: a hint, or what is wrong. */
export function AuthSection({ title, footer, tone, children }: AuthSectionProps) {
  const colors = useM3Colors();
  const error = tone === 'error' && Boolean(footer);
  return <SectionTone.Provider value={error}>
    <View style={styles.section}>
      {title && <Text variant="titleSmall" color={colors.primary} accessibilityRole="header">{title}</Text>}
      {children}
      {footer ? <Text variant="bodySmall" color={error ? colors.error : colors.onSurfaceVariant} style={styles.footer}
        accessibilityLiveRegion={error ? 'polite' : 'none'}>{footer}</Text> : null}
    </View>
  </SectionTone.Provider>;
}

/** A filled text field, its label the placeholder. A password has a show/hide button. */
export function AuthField({ kind, placeholder, value, onChange, onSubmit, autoFocus, ref }: AuthFieldProps) {
  const error = useContext(SectionTone);
  const field = useRef<TextFieldHandle>(null);
  const secret = kind === 'password' || kind === 'newPassword';
  const [shown, setShown] = useState(false);
  const credential = placeholder === 'Password' ? 'password' : placeholder;
  useImperativeHandle(ref, () => ({
    focus: () => field.current?.focus(),
    clear: () => { field.current?.clear(); setShown(false); },
  }), []);
  return <TextField ref={field} label={placeholder} value={value} onChangeText={onChange} onSubmitEditing={onSubmit}
    autoFocus={autoFocus} autoCapitalize="none" autoCorrect={false} error={error}
    secureTextEntry={secret && !shown}
    submitBehavior={kind === 'username' ? 'submit' : 'blurAndSubmit'}
    trailing={secret ? {
      icon: shown ? 'eye.slash' : 'eye', accessibilityLabel: `${shown ? 'Hide' : 'Show'} ${credential}`,
      selected: shown, onPress: () => setShown(now => !now),
    } : undefined}
    {...inputProps[kind]} />;
}

const GroupedActions = createContext(false);

export function AuthActions({ children }: { children: ReactNode }) {
  return <View style={styles.section}><GroupedActions.Provider value>{children}</GroupedActions.Provider></View>;
}

export function AuthSubmit({ title, variant, icon, busyTitle, busy, disabled, destructive, onPress }: AuthSubmitProps) {
  const grouped = useContext(GroupedActions);
  return <Button label={sentenceCase(busy ? busyTitle ?? title : title)} size="m" fill busy={busy} disabled={disabled} destructive={destructive}
    variant={variant === 'secondary' ? 'tonal' : 'filled'} icon={icon} onPress={onPress} style={grouped ? undefined : styles.submit} />;
}

export function AuthWaiting() {
  const colors = useM3Colors();
  return <View style={styles.waiting}>
    <ActivityIndicator size="small" color={colors.onSurfaceVariant} importantForAccessibility="no" />
    <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Waiting for approval…</Text>
  </View>;
}

export function AuthCode({ code }: { code: string }) {
  return <View style={styles.section}>
    <Text variant="headlineLargeEmphasized" selectable accessibilityLabel={code.split('').join(' ')} style={styles.code}>{code}</Text>
    <AuthWaiting />
  </View>;
}

/** A way off the page's main path: a text button, centred. */
export function AuthLink({ title, icon, destructive, onPress }: AuthLinkProps) {
  return <Button label={sentenceCase(title)} icon={icon} variant="text" destructive={destructive} onPress={onPress} style={styles.link} />;
}

export function AuthNote({ text }: AuthNoteProps) {
  const colors = useM3Colors();
  return <View style={[styles.note, { backgroundColor: colors.surfaceContainer }]}>
    <Text variant="bodyLarge" color={colors.onSurface}>{text}</Text>
  </View>;
}

/** The server being signed in to, with its address and version, and the way to another one. */
export function AuthServer({ server, onChange }: AuthServerProps) {
  const colors = useM3Colors();
  return <View style={[styles.server, { backgroundColor: colors.surfaceContainerHigh }]}>
    <View style={[styles.serverIcon, { backgroundColor: colors.secondaryContainer }]}>
      <Icon name="server.rack" size={24} color={colors.onSecondaryContainer} />
    </View>
    <View style={styles.serverText} accessible accessibilityLabel={[server.name, displayAddress(server.url), server.version && serverVersion(server.version)].filter(Boolean).join(', ')}>
      <Text variant="titleMedium" color={colors.onSurface} numberOfLines={1}>{server.name}</Text>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1} ellipsizeMode="middle">{displayAddress(server.url)}</Text>
      {Boolean(server.version) && <Text variant="bodySmall" color={colors.onSurfaceVariant} numberOfLines={1}>{serverVersion(server.version)}</Text>}
    </View>
    <Button label="Change" variant="text" accessibilityLabel="Change server" onPress={onChange} style={styles.change} />
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 24, gap: 20, width: '100%', maxWidth: 560, alignSelf: 'center' },
  header: { alignItems: 'center', gap: 12, marginBottom: 8 },
  mark: { marginBottom: 8 },
  center: { textAlign: 'center' },
  section: { gap: 12 },
  waiting: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 },
  code: { textAlign: 'center', fontFamily: 'monospace', fontWeight: 'bold', letterSpacing: 4 },
  footer: { paddingHorizontal: 16, marginTop: -8 },
  submit: { marginTop: 4 },
  link: { alignSelf: 'center' },
  note: { borderRadius: 16, padding: 16 },
  // Too narrow for the details and Change side by side (a small phone, large text), Change wraps under them.
  server: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', rowGap: 4, columnGap: 16, paddingVertical: 12, paddingLeft: 16, paddingRight: 8, borderRadius: 24 },
  serverIcon: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  serverText: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 170 },
  change: { marginLeft: 'auto' },
});

// Only the iOS form hosts a SwiftUI stack. Android handles Back with SystemBack.
export function AuthStack({ children }: { path: string[]; onBack: (depth: number) => void; children: ReactNode }) {
  return children;
}

export function AuthDestination({ children }: { value: string; children: ReactNode; didLeave: () => void }) {
  return children;
}
