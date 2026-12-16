import {
  Button, Form, Host, HStack, NavigationStack, Picker, ProgressView, RNHostView, Section, SecureField, Spacer, Text, TextField, Toolbar, ToolbarItem,
  VStack, useNativeState, type SecureFieldRef, type TextFieldRef,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityLabel, autocorrectionDisabled, defaultScrollAnchorForRole, buttonStyle, controlSize, disabled, font, foregroundStyle,
  frame, keyboardType, lineLimit, listRowBackground, listRowInsets, minimumScaleFactor, multilineTextAlignment, navigationTitle, onSubmit, padding,
  pickerStyle, scrollDismissesKeyboard, submitLabel, tag, textContentType, textInputAutocapitalization, tint, toolbarTitleDisplayMode, truncationMode,
} from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, PlatformColor, StyleSheet, useWindowDimensions, View } from 'react-native';
import { BrandMark } from '../BrandMark';
import { isAccessibilitySize } from '../fontScale';
import { Symbol } from '../native/Controls';
import { useProminentTint } from '../SheetStack';
import { useColors } from '../theme';
import { displayAddress, serverVersion } from './address';
import type {
  AuthFieldProps, AuthLinkProps, AuthNoteProps, AuthPageProps, AuthSectionProps, AuthServerProps, AuthSubmitProps, FieldKind, ServerChoice, ServerPickerProps,
} from './AuthForm';

export type { FieldHandle, ServerChoice } from './AuthForm';

export function ServerPicker({ value, onChange }: ServerPickerProps) {
  return <Section>
    <Picker label="Server Type" selection={value} onSelectionChange={(next: ServerChoice) => onChange(next)}
      modifiers={[pickerStyle('menu'), accessibilityLabel('Server type')]}>
      <Text modifiers={[tag('squirmy')]}>Squirmy</Text>
      <Text modifiers={[tag('subsonic')]}>OpenSubsonic</Text>
      <Text modifiers={[tag('jellyfin')]}>Jellyfin</Text>
      <Text modifiers={[tag('plex')]}>Plex</Text>
      <Text modifiers={[tag('emby')]}>Emby</Text>
    </Picker>
  </Section>;
}

const markSize = 84;

const clearRow = [listRowBackground('clear'), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })];

const fieldModifiers: Record<FieldKind, ReturnType<typeof textContentType>[]> = {
  url: [keyboardType('url'), textContentType('URL'), submitLabel('go')],
  username: [textContentType('username'), submitLabel('next')],
  password: [textContentType('password'), submitLabel('go')],
  newPassword: [textContentType('newPassword'), submitLabel('go')],
  code: [textContentType('oneTimeCode'), submitLabel('next')],
};

/**
 * A sign-in page: the mark, the title and what to do, then the form. While the keyboard is up
 * the mark steps aside, so the fields and the button under them stay above it. On an iPad the
 * form keeps a readable width. Adding an account gets the system's Cancel, back to the account
 * that was in use.
 */
export function AuthPage({ title, message, onCancel, children }: AuthPageProps) {
  const colors = useColors();
  const typing = useKeyboardShown();
  // Under a navigation bar, the title moves into it while typing, which leaves room for the fields and the button.
  const header = !(typing && onCancel);
  // Anchored at the bottom as the keyboard takes room, so the button under the fields stays in view.
  const form = <Form modifiers={[scrollDismissesKeyboard('interactively'), defaultScrollAnchorForRole('bottom', 'sizeChanges'),
    frame({ maxWidth: readableWidth }), frame({ maxWidth: Infinity })]}>
    {header && <Section modifiers={clearRow}>
      <VStack spacing={8} modifiers={[frame({ maxWidth: Infinity }), padding({ top: typing ? 4 : 28, bottom: 4 })]}>
        {!typing && <VStack modifiers={[padding({ bottom: 4 })]}>
          <RNHostView matchContents>
            <View style={styles.mark}><BrandMark size={markSize} /></View>
          </RNHostView>
        </VStack>}
        <Text modifiers={[font({ textStyle: typing ? 'title2' : 'title', weight: 'bold' }), multilineTextAlignment('center'),
          accessibilityAddTraits(['isHeader'])]}>{title}</Text>
        <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted), multilineTextAlignment('center')]}>{message}</Text>
      </VStack>
    </Section>}
    {children}
  </Form>;
  // The form is hosted in a React Native view, which is what has to make room for the keyboard.
  return <KeyboardAvoidingView behavior="padding" style={[styles.page, styles.grouped]}>
    <Host style={styles.page}>
      {onCancel ? <CancelStack title={header ? '' : title} onCancel={onCancel}>{form}</CancelStack> : form}
    </Host>
  </KeyboardAvoidingView>;
}

/** The widest a sign-in form gets, as on an iPad: the system's readable width. */
const readableWidth = 560;

function CancelStack({ title, onCancel, children }: { title: string; onCancel: () => void; children: ReactNode }) {
  const colors = useColors();
  return <NavigationStack>
    <Toolbar>
      <VStack modifiers={[navigationTitle(title), toolbarTitleDisplayMode('inline'), frame({ maxWidth: Infinity, maxHeight: Infinity })]}>{children}</VStack>
      <Toolbar.Content>
        <ToolbarItem placement="cancellationAction">
          <Button label="Cancel" onPress={onCancel} modifiers={[tint(colors.accent)]} />
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  </NavigationStack>;
}

/** Whether the keyboard is up, from the moment it starts to rise. */
function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', () => setShown(true));
    const hide = Keyboard.addListener('keyboardWillHide', () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return shown;
}

export function AuthSection({ footer, tone, children }: AuthSectionProps) {
  const colors = useColors();
  return <Section footer={footer
    ? <Text modifiers={[foregroundStyle(tone === 'error' ? colors.danger : colors.muted)]}>{footer}</Text>
    : undefined}>
    {children}
  </Section>;
}

export function AuthField({ kind, placeholder, value, onChange, onSubmit: submit, autoFocus, ref }: AuthFieldProps) {
  const text = useNativeState(value);
  const field = useRef<TextFieldRef & SecureFieldRef>(null);
  // SwiftUI applies autoFocus whenever a form row reappears, which happens when a section
  // around it changes; only the first appearance should take focus.
  const [focusedOnce, setFocusedOnce] = useState(false);
  const focus = autoFocus && !focusedOnce;
  const onFocusChange = (focused: boolean) => {
    if (focused) setFocusedOnce(true);
  };
  useImperativeHandle(ref, () => ({ focus: () => { void field.current?.focus(); }, clear: () => text.set('') }), [text]);
  const modifiers = [
    accessibilityLabel(placeholder), autocorrectionDisabled(), textInputAutocapitalization('never'),
    ...fieldModifiers[kind], ...(submit ? [onSubmit(submit)] : []),
  ];
  return kind === 'password' || kind === 'newPassword'
    ? <SecureField ref={field} text={text} onTextChange={onChange} onFocusChange={onFocusChange} placeholder={placeholder}
      autoFocus={focus} modifiers={modifiers} />
    : <TextField ref={field} text={text} onTextChange={onChange} onFocusChange={onFocusChange} placeholder={placeholder}
      autoFocus={focus} modifiers={modifiers} />;
}

export function AuthSubmit({ title, busyTitle, busy, disabled: off, destructive, onPress }: AuthSubmitProps) {
  const colors = useColors();
  const prominent = useProminentTint();
  // Busy keeps the accent fill (a disabled button turns gray and hides the spinner); the
  // screen ignores presses meanwhile. The row's height is fixed so the spinner moves nothing.
  return <Section modifiers={clearRow}>
    <Button onPress={onPress} modifiers={[
      buttonStyle(isLiquidGlassAvailable() ? 'glassProminent' : 'borderedProminent'), controlSize('large'), tint(destructive ? colors.danger : prominent),
      disabled(Boolean(off) && !busy), accessibilityLabel(busy ? busyTitle ?? title : title),
    ]}>
      <HStack spacing={8} modifiers={[frame({ maxWidth: Infinity, minHeight: 24, maxHeight: 24 })]}>
        {busy && <ProgressView modifiers={[controlSize('small'), tint('white')]} />}
        <Text modifiers={[font({ textStyle: 'headline' }), foregroundStyle('white'), lineLimit(1)]}>{busy ? busyTitle ?? title : title}</Text>
      </HStack>
    </Button>
  </Section>;
}

export function AuthLink({ title, icon, destructive, onPress }: AuthLinkProps) {
  const colors = useColors();
  const color = destructive ? colors.danger : colors.accent;
  return <Button onPress={onPress} modifiers={[tint(color)]}>
    <HStack spacing={10}>
      {icon && <Symbol name={icon} size={17} color={color} />}
      <Text modifiers={[foregroundStyle(color)]}>{title}</Text>
    </HStack>
  </Button>;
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
          <Symbol name="server.rack" size={20} color={symbol} />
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
  page: { flex: 1 },
  grouped: { backgroundColor: PlatformColor('systemGroupedBackground') },
  mark: { width: markSize, height: markSize },
});
