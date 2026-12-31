import {
  Button, Host, HStack, NavigationDestination, NavigationStack, ProgressView, RNHostView, Section, SecureField, Spacer, Text, TextField, Toolbar, ToolbarItem,
  VStack, useNativeState, type SecureFieldRef, type TextFieldRef,
} from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, accessibilityRemoveTraits, autocorrectionDisabled,
  buttonStyle, controlSize, disabled, fixedSize, font, foregroundStyle,
  frame, kerning, keyboardType, lineLimit, listRowBackground, listRowInsets, listSectionMargins, minimumScaleFactor, multilineTextAlignment, onDisappear, onSubmit, padding,
  submitLabel, textContentType, textInputAutocapitalization, textSelection, tint, truncationMode,
} from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { createContext, useContext, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Platform, PlatformColor, StyleSheet, useWindowDimensions, View } from 'react-native';
import { AuthFormView } from '../../modules/lists/auth';
import { BrandMark } from '../BrandMark';
import { isAccessibilitySize } from '../fontScale';
import { IconButton, Symbol } from '../native/Controls';
import { useProminentTint } from '../SheetStack';
import { SheetPickerRow } from '../SheetUI';
import { palettesFor, useColors } from '../theme';
import { displayAddress, serverVersion } from './address';
import type {
  AuthFieldProps, AuthLinkProps, AuthNoteProps, AuthPageProps, AuthSectionProps, AuthServerProps, AuthSubmitProps, FieldKind, ServerChoice, ServerPickerProps,
} from './AuthForm';

export type { FieldHandle, ServerChoice } from './AuthForm';

const serverOptions: { value: ServerChoice; label: string }[] = [
  { value: 'squirmy', label: 'Squirmy' },
  { value: 'subsonic', label: 'OpenSubsonic' },
  { value: 'jellyfin', label: 'Jellyfin' },
  { value: 'plex', label: 'Plex' },
  { value: 'emby', label: 'Emby' },
];

export function ServerPicker({ value, onChange }: ServerPickerProps) {
  return <SheetPickerRow label="Server Type" value={value} options={serverOptions} onChange={onChange} />;
}

const markSize = 84;

const clearRow = [listRowBackground('clear'), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })];
const fieldRow = [frame({ minHeight: 44 }), listRowInsets({ top: 4, leading: 20, bottom: 4, trailing: 8 })];

const fieldModifiers: Record<FieldKind, ReturnType<typeof textContentType>[]> = {
  url: [keyboardType('url'), textContentType('URL'), submitLabel('go')],
  username: [textContentType('username'), submitLabel('next')],
  password: [textContentType('password'), submitLabel('go')],
  newPassword: [textContentType('newPassword'), submitLabel('go')],
  code: [textContentType('oneTimeCode'), submitLabel('go')],
};

const Pushed = createContext(false);

/**
 * A sign-in page: the mark, the title and what to do, then the form. While the keyboard is up
 * the mark steps aside, so the fields and the button under them stay above it. On an iPad the
 * form keeps a readable width. Adding an account gets the system's Cancel, back to the account
 * that was in use.
 */
export function AuthPage({ title, message, onCancel, children }: AuthPageProps) {
  const colors = useColors();
  const hasBar = useContext(Pushed) || Boolean(onCancel);
  return <Toolbar>
    <AuthFormView title={title} message={message} mutedColor={colors.muted} hasBar={hasBar}>
      <RNHostView matchContents>
        <View style={styles.mark}><BrandMark size={markSize} /></View>
      </RNHostView>
      {children}
    </AuthFormView>
    <Toolbar.Content>
      {onCancel && <ToolbarItem placement="topBarTrailing">
        <Button label="Cancel" onPress={onCancel} />
      </ToolbarItem>}
    </Toolbar.Content>
  </Toolbar>;
}

export function AuthDestination({ value, children, didLeave }: { value: string; children: ReactNode; didLeave: () => void }) {
  return <NavigationDestination value={value}>
    <Pushed.Provider value>
      <VStack modifiers={[onDisappear(didLeave)]}>{children}</VStack>
    </Pushed.Provider>
  </NavigationDestination>;
}

export function AuthStack({ path, onBack, children }: { path: string[]; onBack: (depth: number) => void; children: ReactNode }) {
  return <Host style={styles.page}>
    <NavigationStack path={path} onPathChange={next => { if (next.length < path.length) onBack(next.length); }}>
      {children}
    </NavigationStack>
  </Host>;
}

export function AuthSection({ title, footer, tone, children }: AuthSectionProps) {
  const colors = useColors();
  // Switching SwiftUI's Section initializer drops focus. A section without a standing hint
  // shows transient errors as its last row, so it never needs an empty footer slot.
  const [hasFooter] = useState(Boolean(footer) && tone !== 'error');
  const message = footer ? <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(tone === 'error' ? colors.danger : colors.muted)]}>
    {footer}
  </Text> : null;
  return <Section title={title} footer={hasFooter && message}>
    {children}
    {!hasFooter && message}
  </Section>;
}

export function AuthField({ kind, placeholder, value, onChange, onSubmit: submit, autoFocus, ref }: AuthFieldProps) {
  const colors = useColors();
  // Both native controls bind to this same buffer. Re-seeding it from the last JS change
  // event when revealing a password could lose the most recent keystroke.
  const text = useNativeState(value);
  const field = useRef<TextFieldRef & SecureFieldRef>(null);
  const secret = kind === 'password' || kind === 'newPassword';
  const [shown, setShown] = useState(false);
  const credential = placeholder === 'Password' ? 'password' : placeholder;
  // The outgoing control can report a blur after its replacement has taken focus.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  // Focus on first appearance only, or when replacing a focused password control.
  const [focused, setFocused] = useState<boolean>();
  const focus = focused === undefined ? autoFocus : secret && focused;
  useImperativeHandle(ref, () => ({
    focus: () => { void field.current?.focus(); },
    clear: () => { text.set(''); setShown(false); },
  }), [text]);
  const modifiers = [
    accessibilityLabel(placeholder), autocorrectionDisabled(), textInputAutocapitalization('never'),
    ...fieldModifiers[kind], ...(submit ? [onSubmit(submit)] : []),
  ];
  const Field = secret && !shown ? SecureField : TextField;
  const input = <Field ref={field} text={text} onTextChange={onChange} onFocusChange={next => {
    if (shownRef.current === shown) setFocused(next);
  }} placeholder={placeholder}
    autoFocus={focus} modifiers={modifiers} />;
  if (Platform.isTV || kind === 'code') return input;
  return <HStack spacing={4} modifiers={fieldRow}>
    {input}
    {secret
      ? <IconButton symbol={shown ? 'eye.slash' : 'eye'} label={`${shown ? 'Hide' : 'Show'} ${credential}`}
        color={colors.muted} onPress={() => setShown(now => !now)} />
      : Boolean(value) && <IconButton symbol="xmark.circle.fill" size={17} label={`Clear ${placeholder}`} color={colors.muted}
        onPress={() => { text.set(''); onChange(''); }} />}
  </HStack>;
}

const GroupedActions = createContext(false);
// The dark palette's pale red is for text. A white label needs the deeper red in both appearances.
const destructiveTint = palettesFor(false, false).light.danger;

/** Related actions share a clear row, without the gap between Form sections. */
export function AuthActions({ children }: { children: ReactNode }) {
  return <Section modifiers={[...clearRow, listSectionMargins({ edges: 'vertical', length: 4 })]}>
    <VStack spacing={12}><GroupedActions.Provider value>{children}</GroupedActions.Provider></VStack>
  </Section>;
}

export function AuthSubmit({ title, variant = 'primary', icon, busyTitle, busy, disabled: off, destructive, onPress }: AuthSubmitProps) {
  const colors = useColors();
  const prominent = useProminentTint();
  const grouped = useContext(GroupedActions);
  const large = isAccessibilitySize(useWindowDimensions().fontScale);
  const primary = variant === 'primary';
  const style = isLiquidGlassAvailable() ? (primary ? 'glassProminent' : 'glass') : (primary ? 'borderedProminent' : 'bordered');
  // Busy keeps its fill and spinner. Only an unavailable action gets the disabled label.
  const inactive = Boolean(off) && !busy;
  const label = busy ? busyTitle ?? title : title;
  const color = primary ? 'white' : colors.text;
  const button = <Button onPress={busy ? undefined : onPress} modifiers={[
    buttonStyle(style), controlSize('large'), ...(primary ? [tint(destructive ? destructiveTint : prominent)] : []),
    disabled(inactive), accessibilityLabel(label), ...(busy ? [accessibilityRemoveTraits(['isButton'])] : []),
  ]}>
    <HStack spacing={8} modifiers={[frame({ maxWidth: Infinity, minHeight: 24 })]}>
      {busy ? <ProgressView modifiers={[controlSize('small'), tint(color)]} /> : icon && <Symbol name={icon} size={large ? 24 : 17} color={inactive ? undefined : color} />}
      <Text modifiers={[font({ textStyle: 'headline' }), ...(inactive ? [] : [foregroundStyle(color)]), multilineTextAlignment('center'),
        fixedSize({ horizontal: false, vertical: true })]}>{label}</Text>
    </HStack>
  </Button>;
  return grouped ? button : <Section modifiers={clearRow}>{button}</Section>;
}

export function AuthLink({ title, icon, destructive, onPress }: AuthLinkProps) {
  const colors = useColors();
  const large = isAccessibilitySize(useWindowDimensions().fontScale);
  const color = destructive ? colors.danger : colors.accent;
  return <Button role={destructive ? 'destructive' : undefined} onPress={onPress} modifiers={[tint(color)]}>
    <HStack spacing={10}>
      {icon && <HStack modifiers={[frame({ width: large ? 32 : 26 })]}>
        <Symbol name={icon} size={large ? 24 : 17} color={destructive ? colors.danger : colors.muted} />
      </HStack>}
      <Text modifiers={[foregroundStyle(color)]}>{title}</Text>
    </HStack>
  </Button>;
}

export function AuthWaiting() {
  const colors = useColors();
  return <HStack spacing={8} modifiers={[frame({ maxWidth: Infinity })]}>
    <ProgressView modifiers={[controlSize('small'), tint(colors.muted), accessibilityHidden(true)]} />
    <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted)]}>Waiting for approval…</Text>
  </HStack>;
}

export function AuthCode({ code }: { code: string }) {
  return <VStack spacing={12} modifiers={[frame({ maxWidth: Infinity }), padding({ vertical: 12 })]}>
    <Text modifiers={[font({ textStyle: 'largeTitle', weight: 'bold', design: 'monospaced' }), kerning(4), lineLimit(1),
      minimumScaleFactor(0.5), textSelection(true), accessibilityLabel(code.split('').join(' '))]}>{code}</Text>
    <AuthWaiting />
  </VStack>;
}

export function AuthNote({ text }: AuthNoteProps) {
  return <Text modifiers={[font({ textStyle: 'body' })]}>{text}</Text>;
}

export function AuthServer({ server, onChange }: AuthServerProps) {
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  // A symbol in a row is never the accent on the iPhone and iPad (`docs/ios-design.md`): the purple is Change's.
  const symbol = Platform.isTV ? colors.accent : colors.muted;
  // At accessibility sizes the card stacks, so the address gets the full width: it is how the
  // person knows which server is asking for their password.
  if (isAccessibilitySize(fontScale)) {
    return <Section title="Server">
      <VStack alignment="leading" spacing={4}>
        <HStack spacing={12}>
          <Symbol name="server.rack" size={28} color={symbol} />
          <Text modifiers={[font({ textStyle: 'body', weight: 'semibold' })]}>{server.name}</Text>
        </HStack>
        {/* On one line, shrunk to fit: wrapped, SwiftUI hyphenates it ("death-grips.org"), which misnames the host. */}
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1), minimumScaleFactor(0.5),
          truncationMode('middle')]}>{displayAddress(server.url)}</Text>
        {Platform.isTV && <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted)]}>{serverVersion(server.version)}</Text>}
      </VStack>
      <Button label="Change Server" onPress={onChange} modifiers={[tint(colors.accent)]} />
    </Section>;
  }
  return <Section title="Server">
    <HStack spacing={12}>
      <Symbol name="server.rack" size={20} color={symbol} />
      <VStack alignment="leading" spacing={2}>
        <Text modifiers={[font({ textStyle: 'body', weight: 'semibold' }), lineLimit(1)]}>{server.name}</Text>
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1), truncationMode('middle')]}>
          {displayAddress(server.url)}
        </Text>
        {/* The TV says which version it found; a phone signing in needs only the server's name and address. */}
        {Platform.isTV && <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1)]}>{serverVersion(server.version)}</Text>}
      </VStack>
      <Spacer minLength={8} />
      <Button label="Change" onPress={onChange} modifiers={[buttonStyle('borderless'), tint(colors.accent), accessibilityLabel('Change server')]} />
    </HStack>
  </Section>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: PlatformColor('systemGroupedBackground') },
  mark: { width: markSize, height: markSize },
});
